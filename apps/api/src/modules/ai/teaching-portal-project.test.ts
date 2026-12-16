import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedRequest } from '../../common/auth.guard';
import { ConnectionError, desktopBinding, desktopPairCode, teachingAuthorization } from './xiaojiu-project';
import { courseProjectLink } from './teaching-portal-course';
import { assertTeachingPortalRequest, assertTeachingVersion, teachingPortalProject, teachingPortalStructured,
  teachingReply, teachingSelection, teachingStatus } from './teaching-portal-project';

const fixture = vi.hoisted(() => ({ home: vi.fn(), send: vi.fn(), status: vi.fn(), http: vi.fn() }));
vi.mock('node:os', async orig => ({ ...await orig<typeof import('node:os')>(), homedir: fixture.home }));
vi.mock('./portal-http', async orig => ({ ...await orig<typeof import('./portal-http')>(), portalHttp: fixture.http }));
vi.mock('./xiaojiu-portal', async orig => ({
  ...await orig<typeof import('./xiaojiu-portal')>(), checkPortal: fixture.status, dispatchTeachingProject: fixture.send,
}));

const actor = 'qa-adult', peer = 'qa-other-adult';
const site = 'https://study.example.test';
const project = { conversationId: randomUUID(), remoteId: randomUUID(), lastRef: randomUUID() };
const script = resolve(__dirname, '../../../../../scripts/operations/bind-ai-desktop.cjs');
let home: string;
function bind(...args: string[]) {
  execFileSync(process.execPath, [script, ...args], {
    env: { ...process.env, USERPROFILE: home, HOME: home }, windowsHide: true, stdio: 'pipe',
  });
}
function grant() {
  bind(desktopPairCode(actor), '--portal-teaching');
  return teachingSelection(actor).version;
}
function request() {
  return {
    headers: { origin: site, 'x-study-actor': actor, 'x-study-teaching': 'confirm-project' },
    user: { id: actor, role: 'parent', status: 'active' }, authSession: { userId: actor }, socket: { remoteAddress: '127.0.0.1' },
  } as unknown as AuthenticatedRequest;
}
const input = { purpose: 'blueprint' as const, modelId: teachingPortalProject, context: '合成课程资料'.repeat(600),
  history: [], message: '生成教学蓝图', system: '教研演练' };
function course(version: string, scope = 'scope', operation = 'outline-0') {
  return teachingPortalStructured(actor, version, scope, operation, input, { type: 'object' }, raw => {
    if ((raw as { count?: number }).count !== 1) throw Error('invalid result');
    return { count: 1 };
  }, async () => {});
}
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'teaching-qa-'));
  fixture.home.mockReturnValue(home);
  vi.stubEnv('CORS_ORIGINS', site + ',http://localhost:3217');
  vi.stubEnv('STUDY_XIAOJIU_PORTAL_PROJECT_ID', 'studyagent');
  vi.stubEnv('XIAOJIU_PORTAL_TOKEN', 'x'.repeat(43));
  vi.stubEnv('STUDY_DATA_DIR', join(home, 'data'));
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe('explicit teaching grant', () => {
  it('keeps local assistant and public teaching opt-ins independent, including revocation and re-pairing', async () => {
    bind(desktopPairCode(actor), '--portal-project');
    const personal = desktopBinding(actor);
    expect(personal).toBeTruthy();
    expect(await teachingStatus(actor)).toBe('unpaired');
    expect(() => teachingSelection(actor)).toThrow();
    expect(fixture.status).not.toHaveBeenCalled();
    const version = grant();
    expect(desktopBinding(actor)).toEqual(personal);
    expect(teachingAuthorization(peer)).toBeNull();
    expect(() => teachingSelection(peer)).toThrow();
    fixture.status.mockResolvedValue({ portal: 'ready', portalProject: 'ready' });
    expect(await teachingStatus(actor)).toEqual('ready');
    bind('teaching-off');
    expect(desktopBinding(actor)).toBe(personal);
    expect(() => assertTeachingVersion(actor, version)).toThrow();
    expect(grant()).not.toBe(version);
    bind('off');
    expect(desktopBinding(actor)).toBeNull();
    expect(teachingAuthorization(actor)).toBeNull();
  });
  it('requires the active paired adult, exact allowed HTTPS or loopback origin, explicit choice and actor header', () => {
    expect(() => assertTeachingPortalRequest(request())).toThrow();
    grant();
    assertTeachingPortalRequest(request());
    const change = (fn: (r: AuthenticatedRequest) => void) => {
      const r = request();
      fn(r);
      expect(() => assertTeachingPortalRequest(r)).toThrow();
    };
    change(r => { r.user.role = 'student'; });
    change(r => { r.authSession.studentId = 'qa'; });
    change(r => { r.authSession.userId = peer; });
    change(r => { delete r.headers.origin; });
    change(r => { r.headers.origin = 'https://unlisted.example.test'; });
    change(r => { delete r.headers['x-study-teaching']; });
    change(r => { r.headers['x-study-actor'] = peer; });
    const local = request();
    local.headers.origin = 'http://localhost:3217';
    assertTeachingPortalRequest(local);
    vi.stubEnv('CORS_ORIGINS', 'http://study.example.test');
    change(r => { r.headers.origin = 'http://study.example.test'; });
    expect(fixture.send).not.toHaveBeenCalled();
  });
  it('does not make a request after rotating the key or switching the project', async () => {
    const version = grant();
    vi.stubEnv('XIAOJIU_PORTAL_TOKEN', 'y'.repeat(43));
    await expect(teachingReply({ owner: actor, version, text: '计算', requestId: randomUUID(), beforeSend: async () => {} })).rejects.toThrow();
    vi.stubEnv('XIAOJIU_PORTAL_TOKEN', 'x'.repeat(43));
    vi.stubEnv('STUDY_XIAOJIU_PORTAL_PROJECT_ID', 'other');
    await expect(course(version)).rejects.toThrow();
    expect(fixture.send).not.toHaveBeenCalled();
  });
  it('hands over complete long input, cleans the file and continues only within the same course', async () => {
    const version = grant();
    let file = '';
    fixture.send.mockImplementation(async (_turn, text, valid) => {
      expect(valid()).toBe(true);
      file = text.split('文件路径 ')[1];
      expect(JSON.parse(readFileSync(file, 'utf8')).context).toEqual(input.context);
      expect(Buffer.byteLength(text)).toBeLessThan(2400);
      return { portalLink: project, reply: '{"count":1}' };
    });
    expect(await course(version)).toMatchObject({ count: 1, modelId: teachingPortalProject });
    expect(courseProjectLink(version, 'scope')).toEqual(project);
    expect(courseProjectLink(version, 'other')).toBeUndefined();
    expect(existsSync(file)).toBe(false);
    fixture.http.mockResolvedValue({ conversation: {
      id: project.conversationId, remoteId: project.remoteId, status: 'completed', projectId: 'studyagent', source: 'desktop',
    }, messages: [{ role: 'assistant', sourceRef: project.lastRef, text: '{"count":1}' }] });
    await course(version);
    expect(fixture.send).toHaveBeenCalledTimes(1);
    await course(version, 'scope', 'lesson-0-0');
    await course(version, 'different-course');
    expect(fixture.send.mock.calls.map(c => c[0].prior)).toEqual([undefined, project, undefined]);
    expect(existsSync(file)).toBe(false);
  });
  it('rejects malformed output, cleans the file and does not resend an uncertain request', async () => {
    const version = grant();
    fixture.send.mockResolvedValueOnce({ portalLink: project, reply: '{"count":0}' });
    await expect(course(version)).rejects.toThrow();
    expect(courseProjectLink(version, 'scope')).toBeUndefined();
    fixture.send.mockRejectedValueOnce(new ConnectionError('assistant_portal_uncertain', 'check the desktop'));
    await expect(course(version)).rejects.toThrow();
    await expect(course(version)).rejects.toThrow();
    expect(fixture.send).toHaveBeenCalledTimes(2);
    expect(readdirSync(join(home, '.studyagent-xiaojiu', 'course-tasks')).filter(f => f.endsWith('.json'))).toEqual([]);
  });
});
