import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantMessage } from '../../infrastructure/in-memory-store.service';
import type { AssistantPreparation } from './assistant-turn-record';

const mock = vi.hoisted(() => ({
  home: vi.fn<() => string>(), poll: vi.fn(), status: vi.fn(), codex: vi.fn(), api: vi.fn(),
}));
vi.mock('node:os', async importOriginal => ({ ...await importOriginal<typeof import('node:os')>(), homedir: mock.home }));
vi.mock('node:timers/promises', () => ({ setTimeout: mock.poll }));
vi.mock('./codex-web', () => ({ codexWebStatus: mock.status, runCodexWeb: mock.codex }));
vi.mock('./direct-api', async original => ({ ...await original<typeof import('./direct-api')>(), runDirectApi: mock.api }));
import { DirectApiError } from './direct-api';
import { assertPersonalVersion, configureDeepSeek, isPersonal, personalConnections, personalReply, personalSelection, providerHistory } from './assistant-connections';
import { desktopBinding, desktopPairCode, pluginReady, projectReply } from './xiaojiu-project';

const owner = 'synthetic-owner', other = 'synthetic-neighbour', key = 'synthetic-local-key';
let home: string, root: string;
function write(name: string, data: object) {
  writeFileSync(join(root, name), JSON.stringify(data), { mode: 0o600 });
}
function bind(actor = owner) {
  write('account.json', { v: 1, pairCode: desktopPairCode(actor), generation: randomUUID() });
}
function heartbeat(at = Date.now()) { write('plugin.json', { v: 1, at }); }
function prepare(id: Parameters<typeof personalSelection>[1], actor = owner): AssistantPreparation {
  return {
    session: { id: 'synthetic-session', pageContext: 'studio', userRole: 'parent', studentId: null, subject: null,
      contextRefType: null, contextRefId: null, status: 'active' },
    message: '17 加 25 是多少？', history: [], requestedModelId: id, ...personalSelection(actor, id),
    contextJson: '{"independentStudy":true}', bindingHash: 'context-hash', contextVersion: '1',
  };
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'study-connections-'));
  root = join(home, '.studyagent-xiaojiu');
  mkdirSync(root, { mode: 0o700 });
  mock.home.mockReturnValue(home);
  mock.poll.mockRejectedValue(new Error('unexpected extra poll'));
  mock.status.mockResolvedValue('ready');
  vi.stubEnv('STUDY_DATA_DIR', join(home, 'data'));
  vi.stubEnv('STUDY_XIAOJIU_PROJECT', join(home, 'StudyAgent'));
});
afterEach(() => {
  for (const actor of [owner, other]) configureDeepSeek(actor, { key: null });
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe('personal assistant connections', () => {
  it('shows desktop connections only to the paired account in this deployment, independently of API keys', async () => {
    bind();
    heartbeat();
    expect(await personalConnections(other)).toMatchObject({ paired: false, plugin: 'unpaired', codex: 'unpaired', api: false, models: [] });
    expect(mock.status).not.toHaveBeenCalled();
    const current = await personalConnections(owner);
    expect(current.models.map(model => model.id)).toEqual(['personal-xiaojiu', 'personal-codex']);
    expect(current.pairCode).not.toBe(desktopPairCode(other));
    expect(() => personalSelection(other, 'personal-codex')).toThrow(ForbiddenException);
    expect(() => personalSelection(other, 'personal-xiaojiu')).toThrow(ForbiddenException);
    vi.stubEnv('STUDY_DATA_DIR', join(home, 'another-data'));
    expect(desktopBinding(owner)).toBeNull();
    expect(isPersonal('__proto__')).toBe(false);
    expect(isPersonal('auto')).toBe(false);
  });

  it('isolates two keys, never serializes them in status or queued input, and rejects arbitrary API options', async () => {
    expect(configureDeepSeek(owner, { key: '  ' + key + '  ' })).toEqual({ configured: true });
    const task = prepare('personal-deepseek');
    expect(JSON.stringify([await personalConnections(owner), task])).not.toContain(key);
    expect((await personalConnections(other)).api).toBe(false);
    expect(() => configureDeepSeek(owner, { key, baseUrl: 'https://invalid.example' })).toThrow('有效');
    expect(() => configureDeepSeek(other, { key: 'invalid\nkey' })).toThrow('有效');
    configureDeepSeek(other, { key: 'different-synthetic-key' });
    await expect(personalReply(other, task, 'instructions')).rejects.toThrow(ForbiddenException);
    expect(mock.api).not.toHaveBeenCalled();
    mock.api.mockResolvedValue('{"reply":" 42 "}');
    expect(await personalReply(owner, task, 'instructions')).toMatchObject({ source: 'direct-api', reply: '42', evidenceIds: [] });
    expect(mock.api.mock.calls[0][1]).toEqual({ DEEPSEEK_API_KEY: key });
    expect(mock.api.mock.calls[0][0].prompt).not.toContain(key);
    expect(configureDeepSeek(owner, { key: null })).toEqual({ configured: false });
    expect(() => personalSelection(owner, 'personal-deepseek')).toThrow(ForbiddenException);
    expect((await personalConnections(other)).api).toBe(true);
  });

  it('expires the eight-hour key and aborts a pending request even if a late answer arrives', async () => {
    vi.useFakeTimers();
    configureDeepSeek(owner, { key });
    let complete!: (value: string) => void;
    mock.api.mockReturnValue(new Promise<string>(resolve => { complete = resolve; }));
    const task = prepare('personal-deepseek');
    const pending = personalReply(owner, task, 'instructions');
    const signal = mock.api.mock.calls[0][0].signal;
    vi.advanceTimersByTime(8 * 60 * 60 * 1000 - 1);
    expect(signal.aborted).toBe(false);
    expect((await personalConnections(owner)).api).toBe(true);
    vi.advanceTimersByTime(1);
    expect(signal.aborted).toBe(true);
    expect((await personalConnections(owner)).api).toBe(false);
    complete('{"reply":"late"}');
    await expect(pending).rejects.toMatchObject({ taskCode: 'assistant_connection_failed' });
    expect(() => assertPersonalVersion(owner, task)).toThrow(ForbiddenException);
  });

  it('invalidates queued versions on key rotation, desktop re-pairing or changed role, profile and page', async () => {
    configureDeepSeek(owner, { key });
    const stale = prepare('personal-deepseek');
    configureDeepSeek(owner, { key });
    expect(() => assertPersonalVersion(owner, stale)).toThrow(ForbiddenException);
    bind();
    const task = prepare('personal-codex');
    for (const fields of [{ userRole: 'student' }, { pageContext: 'assessment' }, { studentId: 'child' }] as const) {
      await expect(personalReply(owner, { ...task, session: { ...task.session, ...fields } }, 'instructions')).rejects.toThrow(ForbiddenException);
    }
    expect(() => assertPersonalVersion(owner, { ...task, execution: 'direct-api' })).toThrow(ForbiddenException);
    bind();
    await expect(personalReply(owner, task, 'instructions')).rejects.toThrow(ForbiddenException);
    expect(mock.codex).not.toHaveBeenCalled();
  });

  it('reports sanitized failures without sending the question to another channel', async () => {
    configureDeepSeek(owner, { key });
    mock.api.mockRejectedValue(new DirectApiError('rejected'));
    await expect(personalReply(owner, prepare('personal-deepseek'), 'instructions')).rejects.toMatchObject({
      taskCode: 'assistant_api_rejected', message: '请核对 API 密钥、调用权限和额度',
    });
    expect(mock.codex).not.toHaveBeenCalled();
    bind();
    mock.codex.mockResolvedValueOnce('{"reply":"42","extra":"bad"}').mockResolvedValueOnce('{"reply":"42"}');
    const task = prepare('personal-codex');
    await expect(personalReply(owner, task, 'instructions')).rejects.toMatchObject({ taskCode: 'assistant_connection_failed' });
    expect(await personalReply(owner, task, 'instructions')).toMatchObject({ source: 'codex-web', reply: '42', modelId: 'personal-codex' });
    expect(mock.api).toHaveBeenCalledTimes(1);
  });

  it('classifies personal API failures by type, never by private provider text or arbitrary key phrases', async () => {
    configureDeepSeek(owner, { key });
    const task = prepare('personal-deepseek');
    mock.api.mockRejectedValueOnce(new ServiceUnavailableException('Key rejected ' + key))
      .mockRejectedValueOnce(new DirectApiError('rate-limited'))
      .mockResolvedValueOnce('{"reply":"private","unexpected":"private"}');
    await expect(personalReply(owner, task, 'instructions')).rejects.toMatchObject({
      taskCode: 'assistant_connection_failed', message: '个人模型未正常完成本次回答，请检查连接与授权',
    });
    await expect(personalReply(owner, task, 'instructions')).rejects.toMatchObject({ taskCode: 'assistant_api_rate_limited' });
    await expect(personalReply(owner, task, 'instructions')).rejects.toMatchObject({ taskCode: 'assistant_api_invalid_output' });
    expect(mock.api).toHaveBeenCalledTimes(3);
    expect(mock.codex).not.toHaveBeenCalled();
  });

  it('matches out-of-order answers by reply id and never replays history across personal, server API and legacy channels', () => {
    const models = ['personal-deepseek', 'personal-codex', 'personal-xiaojiu', 'api-deepseek', 'api-other', 'deepseek-v4-flash'];
    const questions: AssistantMessage[] = models.map((model, i) => ({
      id: 'q' + i, sessionId: 'session', createdAt: 'fixture', sender: 'user', content: model + '-question',
    }));
    const replies: AssistantMessage[] = models.map((modelId, i) => ({
      id: 'a' + i, inReplyTo: questions[i].id, sessionId: 'session', createdAt: 'fixture', sender: 'assistant', modelId, content: modelId + '-reply',
    }));
    const rows = [...questions, ...replies.reverse(), { ...questions[0], id: 'orphan', content: 'unpaired private question' }];
    for (const id of [...models, null]) {
      const prefix = id ?? 'deepseek-v4-flash';
      expect(providerHistory(rows, id)).toEqual(id === 'personal-xiaojiu' ? [] : [
        { role: 'user', content: prefix + '-question' }, { role: 'assistant', content: prefix + '-reply' },
      ]);
    }
  });
});

describe('Xiaojiu project exchange in a synthetic operator profile', () => {
  type Request = { id: string; conversation: string; createdAt: number; expiresAt: number; message: string };
  function onRequest(handle: (request: Request) => void) {
    mock.poll.mockImplementationOnce(async () => {
      const name = readdirSync(root).find(path => path.endsWith('.request.json'))!;
      handle(JSON.parse(readFileSync(join(root, name), 'utf8')));
    });
  }
  function answer(row: Request, result: object) { write(row.id + '.result.json', { v: 1, id: row.id, ...result }); }
  const pendingFiles = () => readdirSync(root).filter(name => !['account.json', 'plugin.json'].includes(name));
  beforeEach(() => { bind(); heartbeat(); });

  it('delivers only the selected message and project, keeps a stable opaque conversation, and removes its own files', async () => {
    const task = prepare('personal-xiaojiu');
    task.history.push({ role: 'user', content: 'private-history' });
    const seen: Request[] = [];
    write('unrelated.claim', {});
    for (const session of ['first', 'first', 'second']) {
      onRequest(row => {
        seen.push(row);
        write(row.id + '.claim', {});
        answer(row, { status: 'ok', output: ' 42 ' });
      });
      const input = { ...task, session: { ...task.session, id: session } };
      expect(await personalReply(owner, input, 'private-instructions')).toMatchObject({ reply: '42', source: 'xiaojiu', modelId: 'personal-xiaojiu' });
      expect(pendingFiles()).toEqual(['unrelated.claim']);
    }
    expect(seen[0]).toEqual({ v: 1, id: expect.any(String), conversation: expect.stringMatching(/^[a-f0-9]{64}$/),
      message: task.message, createdAt: expect.any(Number), expiresAt: expect.any(Number), projectPath: join(home, 'StudyAgent') });
    expect(seen[0].id).not.toBe(seen[1].id);
    expect(seen[0].conversation).toBe(seen[1].conversation);
    expect(seen[0].conversation).not.toBe(seen[2].conversation);
    expect(mock.api).not.toHaveBeenCalled();
    expect(mock.codex).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: 'declined' }, 'assistant_plugin_declined'],
    [{ status: 'workspace-missing' }, 'assistant_plugin_offline'],
    [{ status: 'timeout' }, 'assistant_plugin_timeout'],
    [{ status: 'ok', id: randomUUID(), output: 'wrong turn' }, 'assistant_connection_failed'],
    [{ status: 'ok', v: 2, output: 'wrong protocol' }, 'assistant_connection_failed'],
    [{ status: 'ok', output: ' ' }, 'assistant_connection_failed'],
    [{ status: 'ok', output: 'x'.repeat(4001) }, 'assistant_connection_failed'],
  ] as const)('rejects declined or malformed responses and clears the exchange %#', async (result, taskCode) => {
    onRequest(row => answer(row, result));
    await expect(personalReply(owner, prepare('personal-xiaojiu'), 'instructions')).rejects.toMatchObject({ taskCode });
    expect(pendingFiles()).toEqual([]);
    expect(mock.api).not.toHaveBeenCalled();
    expect(mock.codex).not.toHaveBeenCalled();
  });

  it.each(['cancel', 'rebind', 'expire'])('ignores a late matching receipt after %s', async cause => {
    const stop = new AbortController();
    onRequest(row => {
      answer(row, { status: 'ok', output: 'late' });
      if (cause === 'cancel') stop.abort();
      if (cause === 'rebind') bind(other);
      if (cause === 'expire') vi.spyOn(Date, 'now').mockReturnValue(row.expiresAt + 1);
    });
    await expect(projectReply(owner, 'chat', 'question', stop.signal)).rejects.toMatchObject({
      taskCode: cause === 'expire' ? 'assistant_plugin_timeout' : 'assistant_connection_failed',
    });
    expect(pendingFiles()).toEqual([]);
  });

  it('does not enqueue for another account, an aborted task, a stale heartbeat or an invalid binding file', async () => {
    await expect(projectReply(other, 'session', 'question')).rejects.toMatchObject({ taskCode: 'assistant_connection_failed' });
    await expect(projectReply(owner, 'session', 'question', AbortSignal.abort())).rejects.toMatchObject({ taskCode: 'assistant_connection_failed' });
    heartbeat(Date.now() - 21_000);
    expect(pluginReady()).toBe(false);
    expect((await personalConnections(owner)).plugin).toBe('offline');
    await expect(projectReply(owner, 'session', 'question')).rejects.toMatchObject({ taskCode: 'assistant_plugin_offline' });
    write('account.json', { v: 1, pairCode: desktopPairCode(owner), generation: 'invalid-generation' });
    expect(desktopBinding(owner)).toBeNull();
    expect(mock.poll).not.toHaveBeenCalled();
    expect(pendingFiles()).toEqual([]);
  });
});
