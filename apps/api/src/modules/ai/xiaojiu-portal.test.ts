import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkPortal, dispatchTeachingProject, portalAnswer, portalProject, portalReply, portalState, portalVersion, validatePortalText } from './xiaojiu-portal';
import type { AssistantPreparation } from './assistant-turn-record';
import { PortalHttpError } from './portal-http';

const mock = vi.hoisted(() => ({ credential: vi.fn(), http: vi.fn(), authorization: vi.fn() }));
vi.mock('./portal-http', async load => ({
  ...await load<typeof import('./portal-http')>(), portalCredential: mock.credential, portalHttp: mock.http,
}));
vi.mock('./xiaojiu-project', async load => ({
  ...await load<typeof import('./xiaojiu-project')>(), desktopAuthorization: mock.authorization,
}));
vi.mock('node:timers/promises', () => ({ setTimeout: async () => {} }));

const owner = 'synthetic', version = randomUUID(), text = '合成问题', token = 'a'.repeat(43);
const local = { authenticated: true, localWorkspace: true };
const health = { online: true, busy: false };
const target = { id: 'studyagent', name: 'StudyAgent', kind: 'project' };
const source = { desktop: { available: true } };
const job = { operation: 'text.answer', id: randomUUID(), status: 'running' };
const complete = { ...job, status: 'succeeded', result: { text: '42' } };
function prepared(modelId: string): AssistantPreparation {
  return { message: text, modelId, connectionVersion: portalVersion(owner, modelId), portalRequest: { id: randomUUID() },
    history: [{ role: 'user', content: 'not to be forwarded' }] } as AssistantPreparation;
}
function reply(...results: unknown[]) {
  for (const r of results) mock.http.mockResolvedValueOnce(r);
}

beforeEach(() => {
  vi.stubEnv('STUDY_XIAOJIU_PORTAL_PROJECT_ID', '');
  mock.authorization.mockReturnValue({ generation: version, portal: 'project' });
  mock.credential.mockReturnValue(token);
  mock.http.mockRejectedValue(Error('unexpected request'));
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); });

describe('local project portal authorization and transport', () => {
  it('checks the active task after desktop preflight, before writing anything to the project', async () => {
    reply(local, { projects: [target] }, source);
    const check = vi.fn(async () => {
      expect(mock.http.mock.calls.at(-1)?.[1]).toBe('/projects/studyagent/conversation-sources');
      throw Error('revoked session');
    });
    await expect(dispatchTeachingProject({ id: randomUUID() }, text, () => true, AbortSignal.timeout(3000), check))
      .rejects.toMatchObject({ taskCode: 'assistant_portal_failed' });
    expect(check).toHaveBeenCalledOnce();
    expect(mock.http.mock.calls.map(c => c[1])).toEqual(['/session', '/projects', '/projects/studyagent/conversation-sources']);
    expect(mock.http.mock.calls.every(c => !c[3])).toBe(true);
  });
  it('does not read a terminal credential or call HTTP for old or absent bindings', async () => {
    for (const grant of [null, { generation: version }]) {
      mock.authorization.mockReturnValue(grant);
      expect(await portalState(owner, true)).toMatchObject({ portalProject: 'disabled' });
      expect(portalVersion(owner, portalAnswer)).toBeNull();
    }
    expect(mock.credential).not.toHaveBeenCalled();
    expect(mock.http).not.toHaveBeenCalled();
  });
  it('requires distinct local project permission, a registered project and desktop availability', async () => {
    mock.authorization.mockReturnValueOnce({ generation: version, portal: 'answer' });
    expect(portalVersion(owner, portalProject)).toBeNull();
    reply(health, health, local, { projects: [target] }, source);
    expect(await portalState(owner, false)).toEqual({ portal: 'ready', portalProject: 'local-only' });
    expect(await portalState(owner, true)).toEqual({ portal: 'ready', portalProject: 'ready' });
    expect(mock.http.mock.calls.map(c => c[1])).toEqual(['/assistant/status', '/assistant/status', '/session', '/projects',
      '/projects/studyagent/conversation-sources']);
  });
  it.each([{ ...target, name: 'Another project' }, { ...target, id: 'demo' }, { ...target, kind: 'demo' }])(
    'never sends a prompt or falls back to another project when the registration differs %#', async entry => {
      reply(health, local, { projects: [entry] }, local, { projects: [entry] });
      expect(await checkPortal(true, true)).toEqual({ portal: 'ready', portalProject: 'unmapped' });
      await expect(portalReply(owner, prepared(portalProject))).rejects.toMatchObject({ taskCode: 'assistant_portal_failed' });
      expect(mock.http.mock.calls.every(c => !c[3])).toBe(true);
    });
  it('does not expose errors or the terminal credential', async () => {
    mock.http.mockRejectedValueOnce(new PortalHttpError(401)).mockRejectedValueOnce(Error(token));
    expect((await checkPortal(false, false)).portal).toBe('unauthorized');
    expect(await checkPortal(false, false)).toEqual({ portal: 'offline', portalProject: 'disabled' });
    mock.credential.mockReturnValue(undefined);
    expect((await checkPortal(true, true)).portal).toBe('unauthorized');
    expect(mock.http).toHaveBeenCalledTimes(2);
  });
  it('submits only the current question and follows the exact job ID with one idempotency key', async () => {
    reply(job, complete);
    const input = prepared(portalAnswer);
    expect(await portalReply(owner, input)).toEqual({ reply: '42' });
    expect(mock.http.mock.calls).toEqual([
      [token, '/assistant/jobs', expect.any(AbortSignal), { operation: 'text.answer', text }, input.portalRequest!.id],
      [token, '/assistant/jobs/' + job.id, expect.any(AbortSignal), undefined, undefined],
    ]);
    expect(JSON.stringify(input)).not.toContain(token);
  });
  it.each([{ ...complete, id: randomUUID() }, { ...job, status: 'failed' }, { ...complete, operation: 'other' },
    { ...complete, result: { text: ' ' } }])('stops on invalid or failed receipts without a second POST %#', async result => {
    reply(job, result);
    await expect(portalReply(owner, prepared(portalAnswer))).rejects.toMatchObject({ taskCode: 'assistant_portal_uncertain' });
    expect(mock.http.mock.calls.filter(c => c[3])).toHaveLength(1);
  });
  it('rejects revoked grants, changed credentials and cancellations before sending', async () => {
    const input = prepared(portalAnswer);
    await expect(portalReply(owner, input, AbortSignal.abort())).rejects.toThrow();
    mock.credential.mockReturnValue('b'.repeat(43));
    await expect(portalReply(owner, input)).rejects.toThrow();
    mock.authorization.mockReturnValue(null);
    await expect(portalReply(owner, input)).rejects.toThrow();
    expect(mock.http).not.toHaveBeenCalled();
  });
  it('checks UTF-8 bytes and encoded body length, without truncating', () => {
    expect(() => validatePortalText('测'.repeat(800))).not.toThrow();
    for (const bad of ['测'.repeat(801), 'x\u0000', '"'.repeat(2200), ' ']) expect(() => validatePortalText(bad)).toThrow();
  });
});
