import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { directApiSettings, runDirectApi } from './direct-api';

const input = { prompt: '合成测试，解释平均数', timeoutMs: 3000 };
const deepSeek = { DEEPSEEK_API_KEY: 'synthetic-key' };
const compatible = { STUDY_API_BASE_URL: 'https://compatible.example.test/v1/', STUDY_API_KEY: 'custom-key', STUDY_API_MODEL: 'vendor/model:3' };
const schema = { type: 'object', properties: { reply: { type: 'string' } }, required: ['reply'] };
const result = '{"reply":"平均数"}';
const choice = { index: 0, message: { role: 'assistant', content: result, reasoning_content: 'private' }, finish_reason: 'stop' };
const success = () => Response.json({ choices: [choice] });
const event = (delta: object, finish_reason: string | null = null) =>
  'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\r\n\r\n';

describe('direct model API with synthetic credentials', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('needs only the DeepSeek key and exposes neither credentials nor host configuration', async () => {
    const env = { ...deepSeek, OPENAI_BASE_URL: 'https://wrong.example.test', OPENAI_API_KEY: 'speech-only' };
    expect(directApiSettings(env)).toEqual({ model: 'deepseek-flash', label: 'DeepSeek Flash', configured: true });
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => success());
    vi.stubGlobal('fetch', fetcher);
    expect(await runDirectApi({ ...input, schema, expectedModel: 'deepseek-flash' }, env)).toBe(result);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('https://api.deepseek.com/chat/completions');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer synthetic-key' } });
    const payload = JSON.parse(String(init.body));
    expect(payload).toMatchObject({ model: 'deepseek-flash', thinking: { type: 'disabled' }, stream: false, response_format: { type: 'json_object' } });
    expect(payload.messages[0].content).toContain(JSON.stringify(schema));
    expect(payload.messages[1]).toEqual({ role: 'user', content: input.prompt });
    expect(String(init.body)).not.toMatch(/synthetic-key|speech-only|wrong\.example/);
    expect(payload.tools).toBeUndefined();
  });

  it('uses an explicitly configured Chat Completions provider for ordinary text without DeepSeek-only parameters', async () => {
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ choices: [{ ...choice, message: { role: 'assistant', content: '示例' } }] }));
    vi.stubGlobal('fetch', fetcher);
    expect(await runDirectApi(input, { ...deepSeek, ...compatible })).toBe('示例');
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('https://compatible.example.test/v1/chat/completions');
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer custom-key');
    expect(JSON.parse(String(init.body))).toEqual({ messages: expect.any(Array), model: 'vendor/model:3', stream: false });
  });

  it('fails closed for invalid addresses, missing credentials or changed models, before sending any request', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const invalid = [
      {}, { OPENAI_API_KEY: 'speech-only' }, { ...deepSeek, STUDY_API_BASE_URL: compatible.STUDY_API_BASE_URL, STUDY_API_MODEL: 'model' },
      { ...compatible, STUDY_API_MODEL: '' }, { ...compatible, STUDY_API_KEY: 'bad\nkey' }, { ...compatible, STUDY_API_MODEL: 'custom-key' },
      ...['invalid', 'http://provider.example.test', 'https://user:pass@provider.example.test',
        'https://provider.example.test/v1?auth=1', 'https://provider.example.test/v1#fragment'].map(STUDY_API_BASE_URL => ({ ...compatible, STUDY_API_BASE_URL })),
    ];
    for (const env of invalid) {
      expect(directApiSettings(env).configured).toBe(false);
      await expect(runDirectApi(input, env)).rejects.toThrow('未配置');
    }
    await expect(runDirectApi({ ...input, expectedModel: 'old' }, deepSeek)).rejects.toThrow('配置已变化');
    await expect(runDirectApi({ ...input, prompt: '中'.repeat(360_000) }, deepSeek)).rejects.toThrow('请求过大');
    await expect(runDirectApi({ ...input, signal: AbortSignal.abort() }, deepSeek)).rejects.toThrow('已取消');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([[401, '验证失败', 'rejected'], [402, '余额不足', 'rejected'], [403, '拒绝访问', 'rejected'],
    [429, '限额', 'rate-limited'], [400, '未被接受', 'configuration'], [408, '超时', 'timeout'], [504, '超时', 'timeout']] as const)(
    'classifies %i and does not retry or leak a private response', async (status, known, kind) => {
      const fetcher = vi.fn(async () => Response.json({ error: { message: 'private synthetic-key' } }, { status }));
      vi.stubGlobal('fetch', fetcher);
      const call = runDirectApi(input, deepSeek);
      await expect(call).rejects.toThrow(known);
      await expect(call).rejects.toMatchObject({ kind });
      await expect(call).rejects.not.toThrow(/private|synthetic-key/);
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

  it('uses the same request, connection and deadline for one retry, with only safe usage events', async () => {
    const onSend = vi.fn(), onResponse = vi.fn();
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: 'private' }, { status: 503 }))
      .mockResolvedValueOnce(success());
    vi.stubGlobal('fetch', fetcher);
    expect(await runDirectApi({ ...input, onSend, onResponse }, deepSeek)).toBe(result);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]).toEqual(fetcher.mock.calls[1]);
    expect(fetcher.mock.calls[0][1]?.signal).toBe(fetcher.mock.calls[1][1]?.signal);
    expect(onSend.mock.calls).toEqual([[], []]);
    expect(onResponse.mock.calls).toEqual([[503], [200]]);
  });

  it('stops after two attempts, refuses excess backoff and does not mask a terminal response', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ error: 'private' }, { status: 502 }));
    vi.stubGlobal('fetch', fetcher);
    await expect(runDirectApi(input, deepSeek)).rejects.toMatchObject({ kind: 'unavailable' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    fetcher.mockResolvedValueOnce(Response.json({}, { status: 503, headers: { 'Retry-After': '100' } }));
    await expect(runDirectApi(input, deepSeek)).rejects.toMatchObject({ taskCode: 'assistant_api_unavailable' });
    expect(fetcher).toHaveBeenCalledTimes(3);
    fetcher.mockRejectedValueOnce(new Error('private', { cause: { code: 'EAI_AGAIN' } }))
      .mockResolvedValueOnce(Response.json({ error: 'private' }, { status: 403 }));
    await expect(runDirectApi(input, deepSeek)).rejects.toMatchObject({ taskCode: 'assistant_api_rejected' });
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  it('interrupts the retry delay on cancellation or credential revocation without a second send', async () => {
    const abort = new AbortController();
    const fetcher = vi.fn(async () => Response.json({}, { status: 503 }));
    vi.stubGlobal('fetch', fetcher);
    const pending = runDirectApi({ ...input, signal: abort.signal }, deepSeek);
    setTimeout(() => abort.abort(new Error('private')), 10);
    await expect(pending).rejects.toMatchObject({ kind: 'cancelled', message: '本次对话已取消' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('suppresses provider exceptions, invalid output, oversized bodies, tool calls and incomplete replies', async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(Error('private synthetic-key'));
    vi.stubGlobal('fetch', fetcher);
    await expect(runDirectApi(input, deepSeek)).rejects.toThrow(/^无法连接模型 API，请检查网络和服务地址$/);
    for (const invalid of [
      { choices: [{ ...choice, finish_reason: 'length' }] },
      { choices: [{ ...choice, message: { ...choice.message, tool_calls: [{ name: 'tool' }] } }] },
      { choices: [{ ...choice, message: { content: '   ' } }] },
      { choices: [{ ...choice, message: { content: 'x'.repeat(4 * 1024 * 1024) } }] },
      { error: { message: 'private' }, choices: [choice] },
    ]) {
      fetcher.mockResolvedValueOnce(Response.json(invalid));
      await expect(runDirectApi(input, deepSeek)).rejects.toThrow(/^模型 API 未返回完整的有效文本，回答未通过校验$/);
    }
  });

  it('streams only cumulative visible text across split UTF-8, ignoring observer failures and reasoning', async () => {
    const first = Buffer.from(': keepalive\r\n\r\n' + event({ reasoning_content: 'private' }) + event({ content: '{"reply":"平' }));
    const last = Buffer.from(event({ content: '均数"}' }, 'stop') + 'data: [DONE]\n\n');
    const split = first.indexOf('平') + 1;
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      for (const chunk of [first.subarray(0, split), first.subarray(split), last]) controller.enqueue(chunk);
      controller.close();
    } });
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } }));
    vi.stubGlobal('fetch', fetcher);
    const onText = vi.fn(() => { throw Error('observer error'); });
    expect(await runDirectApi({ ...input, schema, onText }, deepSeek)).toBe(result);
    expect(JSON.parse(String(fetcher.mock.calls[0][1].body)).stream).toBe(true);
    expect(onText.mock.calls).toEqual([['{"reply":"平'], [result]]);
  });

  it.each([event({ content: result }, 'stop'), event({ content: result }) + 'data: [DONE]\n\n',
    event({ tool_calls: [{}], content: result }, 'stop') + 'data: [DONE]\n\n'])('rejects interrupted or non-text event streams', async raw => {
    vi.stubGlobal('fetch', async () => new Response(raw, { headers: { 'Content-Type': 'text/event-stream' } }));
    await expect(runDirectApi({ ...input, onText: vi.fn() }, deepSeek)).rejects.toThrow('完整的有效文本');
  });

  it('cancels in-flight work, enforces the deadline and rejects redirects without forwarding credentials', async () => {
    const paths: string[] = [];
    const controller = new AbortController();
    const server = createServer((req, res) => {
      paths.push(req.url!);
      if (req.url?.startsWith('/cancel/')) controller.abort();
      else if (req.url?.startsWith('/redirect/')) res.writeHead(307, { Location: '/other' }).end();
      else res.writeHead(200, { 'Content-Type': 'application/json' }).write('{');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
      const env = (path: string) => ({ ...compatible, STUDY_API_BASE_URL: base + path });
      await expect(runDirectApi({ ...input, signal: controller.signal }, env('/cancel'))).rejects.toThrow('已取消');
      await expect(runDirectApi({ ...input, timeoutMs: 100 }, env('/timeout'))).rejects.toThrow('超时');
      await expect(runDirectApi(input, env('/redirect'))).rejects.toThrow('无法连接');
      expect(paths).toEqual(['/cancel/chat/completions', '/timeout/chat/completions', '/redirect/chat/completions']);
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
