import { EventEmitter } from 'node:events';
import { existsSync, linkSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { spawnMock, terminateMock } = vi.hoisted(() => ({ spawnMock: vi.fn(), terminateMock: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: spawnMock }));
vi.mock('../../common/terminate-child-process', () => ({ terminateChildProcess: terminateMock }));
vi.mock('./codex-command', () => ({ resolveCodexInvocation: (command: string) => ({ command, shell: false }) }));
import { codexWebInvocation, codexWebStatus, runCodexWeb } from './codex-web';

class Child extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  input = '';
}

function respond(code: number | null, stdout = '', stderr = '') {
  const child = new Child();
  spawnMock.mockImplementationOnce(() => {
    child.stdin.on('data', part => { child.input += part.toString(); });
    if (code !== null) child.stdin.on('finish', () => {
      child.stdout.end(stdout);
      child.stderr.end(stderr);
      child.emit('close', code);
    });
    return child;
  });
  return child;
}

const request = { prompt: '合成问题：17 + 25', schema: { type: 'object' }, timeoutMs: 10_000 };
const ready = () => respond(0, '', 'Logged in using ChatGPT\n');
const answer = JSON.stringify({ reply: '42', evidenceIds: [] });
const result = [
  { type: 'thread.started', thread_id: 'synthetic' },
  { type: 'item.completed', item: { type: 'reasoning', text: 'do not expose' } },
  { type: 'item.completed', item: { type: 'agent_message', text: answer } },
  { type: 'turn.completed' },
].map(value => JSON.stringify(value)).join('\n');

describe('Codex Web local authorization', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'study-auth-test-'));
    vi.stubEnv('STUDY_CODEX_WEB_HOME', home);
    vi.stubEnv('STUDY_CODEX_WEB_COMMAND', '');
    vi.stubEnv('CODEX_HOME', join(home, 'other'));
    terminateMock.mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    spawnMock.mockReset();
    terminateMock.mockReset();
    rmSync(home, { recursive: true, force: true });
  });

  it('does not create a profile during status checks or start a browser when logged out', async () => {
    const missing = join(home, 'new');
    vi.stubEnv('STUDY_CODEX_WEB_HOME', missing);
    expect(await codexWebStatus()).toBe('login-required');
    await expect(runCodexWeb(request)).rejects.toThrow('授权');
    expect(existsSync(missing)).toBe(false);
    expect(spawnMock).not.toHaveBeenCalled();
    expect(codexWebInvocation(true).home).toBe(missing);
    expect(existsSync(missing)).toBe(true);
  });

  it('rejects personal, gateway, relative and configured profiles', async () => {
    writeFileSync(join(home, 'config.toml'), 'model_provider="other"');
    for (const candidate of [join(homedir(), '.codex'), join(home, 'other'), 'local', home]) {
      vi.stubEnv('STUDY_CODEX_WEB_HOME', candidate);
      expect(await codexWebStatus()).toBe('unavailable');
    }
    expect(spawnMock).not.toHaveBeenCalled();
  });
  it('does not use an authorization file shared with a different profile', async () => {
    const original = join(home, 'separate-fixture.json');
    writeFileSync(original, '{}');
    linkSync(original, join(home, 'auth.json'));
    expect(await codexWebStatus()).toBe('unavailable');
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it.each([
    [1, 'Not logged in', 'login-required'],
    [0, 'API key configured - private-value', 'login-required'],
    [0, 'Logged in using access token', 'login-required'],
    [1, 'Unexpected error: private-value', 'unavailable'],
    [0, 'status unknown', 'unavailable'],
  ] as const)('checks the actual sign-in method without returning CLI diagnostics %#', async (code, output, expected) => {
    respond(code, '', output);
    expect(await codexWebStatus()).toBe(expected);
    expect(spawnMock.mock.calls[0][1]).toContain('status');
  });

  it('does not run exec with key auth or a relative executable override', async () => {
    respond(0, '', 'Logged in using an API key - private-value');
    await expect(runCodexWeb(request)).rejects.toThrow('授权');
    vi.stubEnv('STUDY_CODEX_WEB_COMMAND', 'relative.cmd');
    expect(await codexWebStatus()).toBe('unavailable');
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it('runs a new tool-disabled job with an empty cwd, clean environment, stdin-only prompt and no thread resume', async () => {
    for (const key of ['CODEX_COMMAND', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'OPENAI_API_KEY', 'OPENAI_BASE_URL',
      'DATABASE_URL', 'DEEPSEEK_API_KEY', 'NODE_OPTIONS', 'XIAOJIU_CHAT_DEFAULT_MODEL']) vi.stubEnv(key, 'private-value');
    ready();
    const child = respond(0, result, 'private-value');
    expect(await runCodexWeb(request)).toBe(answer);
    expect(spawnMock).toHaveBeenCalledTimes(2);
    for (const [command, args, opts] of spawnMock.mock.calls) {
      expect(command).toBe('codex');
      expect(opts.env.CODEX_HOME).toBe(home);
      expect(opts.env.HOME).toBe(opts.cwd);
      expect(opts.env.USERPROFILE).toBe(opts.cwd);
      expect(opts.shell).toBe(false);
      expect(JSON.stringify(opts.env)).not.toContain('private-value');
      expect(opts.cwd).not.toBe(process.cwd());
      expect(existsSync(opts.cwd)).toBe(false);
      expect(args).not.toContain(request.prompt);
    }
    const args = spawnMock.mock.calls[1][1];
    expect(args).toEqual(expect.arrayContaining(['exec', '--json', '--ephemeral', '--ignore-user-config', '--sandbox',
      'read-only', 'features.shell_tool=false', 'features.apps=false', 'features.plugins=false', 'features.hooks=false',
      'features.view_image=false', 'mcp_servers={}', 'project_doc_max_bytes=0', 'web_search="disabled"', 'forced_login_method="chatgpt"']));
    expect(args).not.toContain('--model');
    expect(args).not.toContain('resume');
    expect(child.input).toContain(request.prompt);
    expect(child.input).toContain(JSON.stringify(request.schema));
  });

  it('passes an explicit model as a single argument and does not duplicate the supplied schema', async () => {
    ready();
    const child = respond(0, result);
    const prompt = request.prompt + JSON.stringify(request.schema);
    expect(await runCodexWeb({ ...request, prompt, model: 'gpt-example' })).toBe(answer);
    expect(child.input).toBe(prompt);
    const args = spawnMock.mock.calls[1][1];
    expect(args.slice(-3)).toEqual(['--model', 'gpt-example', '-']);
    await expect(runCodexWeb({ ...request, model: '--dangerously-bypass-approvals-and-sandbox' })).rejects.toThrow('模型配置无效');
    expect(spawnMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    [1, result],
    [0, 'malformed private-value'],
    [0, '{"type":"turn.failed","error":{"message":"private-value"}}'],
    [0, '{"type":"item.completed","item":{"type":"agent_message","text":"private-value"}}'],
    [0, '{"type":"item.started","item":{"type":"command_execution"}}\n' + result],
  ] as const)('fails closed on unsuccessful, incomplete or tool-bearing output %#', async (code, output) => {
    ready();
    respond(code, output, 'private-value');
    await expect(runCodexWeb(request)).rejects.toThrow(/^(Codex 调用失败，请检查登录、模型权限和使用额度|Codex 返回了不允许的工具操作)$/);
  });

  it('stops only its own CLI on cancellation, including a stalled login check', async () => {
    const ctrl = new AbortController();
    const child = respond(null);
    const pending = runCodexWeb({ ...request, signal: ctrl.signal });
    ctrl.abort();
    await expect(pending).rejects.toThrow('已取消');
    expect(terminateMock.mock.calls[0][0]).toBe(child);
    await expect(runCodexWeb({ ...request, signal: ctrl.signal })).rejects.toThrow('已取消');
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it('bounds time spent awaiting an unresponsive model and cleans up the cwd', async () => {
    ready();
    const child = respond(null);
    await expect(runCodexWeb({ ...request, timeoutMs: 100 })).rejects.toThrow('超时');
    expect(terminateMock.mock.calls[0][0]).toBe(child);
    expect(existsSync(spawnMock.mock.calls[1][2].cwd)).toBe(false);
  });
});
