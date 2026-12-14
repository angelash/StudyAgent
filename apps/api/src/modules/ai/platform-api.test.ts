import { afterEach, describe, expect, it, vi } from 'vitest';
import { XiaojiuChatService } from './xiaojiu-chat.service';
import { XiaojiuModelsService } from './xiaojiu-models.service';
import { startTextTransport } from './xiaojiu-text-transport';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

describe('platform model selection', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  it('can run a frozen API model without a CLI and rejects credential or model fallback', async () => {
    vi.stubEnv('XIAOJIU_CHAT_ENABLED', 'false');
    vi.stubEnv('DEEPSEEK_API_KEY', 'synthetic-test-only');
    const models = new XiaojiuModelsService(), chat = new XiaojiuChatService(models);
    const choices = models.withPlatformApi(models.catalog());
    expect(choices.models).toHaveLength(1);
    const selected = models.resolve('auto');
    expect(selected.providerKey).toBe('api');
    expect(selected.id).toBe(choices.defaultModel);
    const request = vi.fn(async () => Response.json({
      choices: [{ message: { role: 'assistant', content: '{"reply":"这是一次独立学习。","evidenceIds":[]}' }, finish_reason: 'stop' }],
    }));
    vi.stubGlobal('fetch', request);
    const input = { modelId: selected.id, system: '测试', context: '{}', history: [], message: '例子' };
    const response = await chat.reply(input);
    expect(response).toMatchObject({ reply: '这是一次独立学习。', modelId: selected.id });
    await expect(chat.reply({ ...input, modelId: 'deepseek-v4-flash' })).rejects.toThrow('已关闭');
    vi.stubEnv('STUDY_API_MODEL', 'new-model');
    await expect(chat.reply(input)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('leaves the original default untouched when both paths exist, and validates API results', async () => {
    vi.stubEnv('XIAOJIU_CHAT_ENABLED', 'true');
    vi.stubEnv('STUDY_API_DEFAULT', 'false');
    vi.stubEnv('DEEPSEEK_API_KEY', 'synthetic-test-only');
    const models = new XiaojiuModelsService(), chat = new XiaojiuChatService(models);
    expect(models.resolve().providerKey).not.toBe('api');
    const api = models.apiOption()!;
    expect(models.catalog().models.some(row => row.id === api.id)).toBe(false);
    vi.stubGlobal('fetch', async () => Response.json({ choices: [{ message: { content: '{"answer":"wrong schema"}' }, finish_reason: 'stop' }] }));
    await expect(chat.reply({ modelId: api.id, context: '', history: [], system: '', message: '匿名' })).rejects.toThrow('未通过');
  });
  it('stops forwarding after a terminal refusal and does not forward raw errors to the CLI', async () => {
    let count = 0;
    const upstream = createServer((_req, res) => {
      count++;
      res.writeHead(403, { 'Content-Type': 'application/json' }).end('{"error":"PRIVATE_REJECTION"}');
    });
    await new Promise<void>(ok => upstream.listen(0, '127.0.0.1', ok));
    const url = 'http://127.0.0.1:' + (upstream.address() as AddressInfo).port;
    const transport = await startTextTransport({ upstream: url, timeoutMs: 3_000, modelId: 'sample' });
    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const res = await fetch(transport.baseUrl + '/responses', { method: 'POST', body: JSON.stringify({ model: 'sample' }) });
        expect(res.status).toBe(403);
        expect(await res.text()).not.toContain('PRIVATE_REJECTION');
      }
      expect(transport.denied()).toBe(true);
      expect(count).toBe(1);
    } finally { await transport.close(); upstream.closeAllConnections(); upstream.close(); }
  });
});
