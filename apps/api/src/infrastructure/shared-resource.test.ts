import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiRequest, setAuthToken } from '../../../web/lib/api';
import { loadLearners } from '../../../web/lib/learners';
import { resetSharedResources, sharedRequest } from '../../../web/lib/shared-resource';

const rows = [{ id: 'learner-a', nickname: '甲', grade: 3 }];
function reply(data: unknown, status = 200) {
  const body = status < 400 ? { data, error: null } : { data: null, error: { code: 'FAILED', message: 'failed' } };
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
function stubFetch(answer: (url: string, call: number) => Response | Promise<Response>) {
  let call = 0;
  const fetcher = vi.fn(async (input: unknown, _init?: RequestInit) => answer(String(input), call++));
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

function delayedResponse() {
  let finish!: (value: Response) => void;
  const response = new Promise<Response>(resolve => { finish = resolve; });
  return { response, finish };
}

function browser(search = '') {
  const host = Object.assign(new EventTarget(), { location: { search }, localStorage: { removeItem: vi.fn() } });
  vi.stubGlobal('window', host);
  return host;
}

describe('shared read cache for workspace lists', () => {
  beforeEach(() => resetSharedResources());
  afterEach(() => { vi.unstubAllGlobals(); resetSharedResources(); });

  it('sends one request for consumers mounted together and gives each its own copy', async () => {
    const fetcher = stubFetch(() => reply(rows));
    const [first, second] = await Promise.all([loadLearners(), loadLearners()]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0][0])).toMatch(/\/api\/learning\/students$/);
    expect(first).toEqual(rows);
    expect(second).toEqual(rows);
    expect(first).not.toBe(second);
    first[0].nickname = 'changed by one page';
    expect(second[0].nickname).toBe('甲');
    expect((await loadLearners())[0].nickname).toBe('甲');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('reuses a settled read only inside its short window', async () => {
    const fetcher = stubFetch(() => reply(rows));
    await sharedRequest('/learning/students');
    await sharedRequest('/learning/students');
    expect(fetcher).toHaveBeenCalledTimes(1);
    await sharedRequest('/learning/students', { maxAgeMs: 0 });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('keeps reads after another read but drops them after any write, including a failed one', async () => {
    const fetcher = stubFetch((_url, call) => { if (call === 4) throw new TypeError('network down'); return reply(rows); });
    await loadLearners();
    await apiRequest('/auth/me');
    await loadLearners();
    expect(fetcher).toHaveBeenCalledTimes(2);
    await apiRequest('/learning/students', { method: 'POST', body: '{}' });
    await loadLearners();
    expect(fetcher).toHaveBeenCalledTimes(4);
    await expect(apiRequest('/learning/students', { method: 'POST', body: '{}' })).rejects.toThrow('暂时无法连接学习服务');
    await loadLearners();
    expect(fetcher).toHaveBeenCalledTimes(6);
  });

  it('does not keep a failed read', async () => {
    const fetcher = stubFetch((_url, call) => call === 0 ? reply(null, 500) : reply(rows));
    await expect(loadLearners()).rejects.toMatchObject({ status: 500 });
    await expect(loadLearners()).resolves.toEqual(rows);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('lets one consumer leave without cancelling the read for the others', async () => {
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const fetcher = stubFetch(async () => { await gate; return reply(rows); });
    const controller = new AbortController();
    const leaving = loadLearners(controller.signal).then(() => 'resolved', error => (error as Error).name);
    const staying = loadLearners();
    controller.abort();
    expect(await leaving).toBe('AbortError');
    release();
    await expect(staying).resolves.toEqual(rows);
    expect(fetcher).toHaveBeenCalledTimes(1);
    resetSharedResources();
    const late = await loadLearners(controller.signal).then(() => 'resolved', error => (error as Error).name);
    expect(late).toBe('AbortError');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('drops reads whenever the signed-in identity is checked again', async () => {
    const fetcher = stubFetch(url => url.endsWith('/auth/me') ? reply({ id: 'user-a', role: 'parent', displayName: 'A', principal: 'a' }) : reply(rows));
    const { refreshSessionUser } = await import('../../../web/lib/session-user');
    await loadLearners();
    await refreshSessionUser();
    await loadLearners();
    expect(fetcher.mock.calls.map(call => String(call[0]).replace(/^.*\/api/, ''))).toEqual(['/learning/students', '/auth/me', '/learning/students']);
  });

  it('isolates explicit owners, learners, subjects and grant versions on the same endpoint', async () => {
    const fetcher = stubFetch(() => reply(rows));
    const scope = { actorId: 'a', studentId: 'one', subject: 'math', accessVersion: 1 };
    await Promise.all([loadLearners(undefined, scope), loadLearners(undefined, { ...scope })]);
    for (const change of [{ actorId: 'b' }, { studentId: 'two' }, { subject: 'english' }, { accessVersion: 2 }]) {
      await loadLearners(undefined, { ...scope, ...change });
    }
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  it('discards a late response on a learner switch, subject switch and return, without resetting account lists', async () => {
    const host = browser('?student=one&subject=math');
    const slow = delayedResponse();
    const fetcher = stubFetch((_url, call) => call === 0 ? slow.response : reply(call));
    const path = '/diagnostics/sessions?studentId=one&subject=math';
    const pending = sharedRequest(path);
    const globalPaths = ['/ai/models', '/ai/model-status', '/learning/students', '/learning/classroom/catalog'];
    const catalogs = globalPaths.map(url => sharedRequest(url));
    host.location.search = '?student=two&subject=math';
    expect(await sharedRequest(path)).toBe(5);
    host.location.search = '?studentId=two&subject=english';
    expect(await sharedRequest(path)).toBe(6);
    host.location.search = '?studentId=one&subject=math';
    expect(await sharedRequest(path)).toBe(7);
    host.location.search = '?student=one&subject=math&panel=checks';
    slow.finish(reply('old'));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(await sharedRequest(path)).toBe(7);
    expect(await Promise.all(globalPaths.map(url => sharedRequest(url)))).toEqual(await Promise.all(catalogs));
    expect(fetcher).toHaveBeenCalledTimes(8);
  });

  it('never delivers a slow learner list across sign out or account re-confirmation', async () => {
    browser();
    const first = delayedResponse(), second = delayedResponse();
    const { refreshSessionUser } = await import('../../../web/lib/session-user');
    stubFetch((url, call) => url.endsWith('/auth/me') ? reply({ id: 'user-b', role: 'parent', displayName: 'B', principal: 'b' })
      : call === 0 ? first.response : call === 1 ? second.response : reply([]));
    const signedOut = loadLearners();
    setAuthToken('');
    const previous = loadLearners();
    await refreshSessionUser();
    await expect(loadLearners()).resolves.toEqual([]);
    first.finish(reply(rows));
    second.finish(reply(rows));
    await expect(signedOut).rejects.toMatchObject({ name: 'AbortError' });
    await expect(previous).rejects.toMatchObject({ name: 'AbortError' });
    await expect(loadLearners()).resolves.toEqual([]);
  });

  it.each([
    ['/students/one/reviewers/grant/revoke', 201],
    ['/students/one/learning-access/sessions/device/revoke', 201],
    ['/privacy/students/one/delete', 201],
    ['/diagnostics/sessions?studentId=one', 403],
    ['/learning/students', 401],
  ] as const)('invalidates outstanding private reads on %s', async (url, status) => {
    const slow = delayedResponse();
    stubFetch((_url, call) => call === 0 ? slow.response : call === 1 ? reply(null, status) : reply([]));
    const pending = loadLearners();
    if (status === 201) await apiRequest(url, { method: 'POST' });
    else await expect(apiRequest(url)).rejects.toMatchObject({ status });
    slow.finish(reply(rows));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await expect(loadLearners()).resolves.toEqual([]);
  });

  it('allows concurrent reads to finish on ordinary saves and unrelated denied AI actions', async () => {
    const slow = delayedResponse();
    stubFetch((_url, call) => call === 0 ? slow.response : call === 2 ? reply(null, 403) : reply([]));
    const pending = loadLearners();
    await apiRequest('/learning/classroom/sessions/example', { method: 'PATCH' });
    await expect(apiRequest('/learning/course-craft', { method: 'POST' })).rejects.toMatchObject({ status: 403 });
    await expect(loadLearners()).resolves.toEqual([]);
    slow.finish(reply(rows));
    await expect(pending).resolves.toEqual(rows);
    await expect(loadLearners()).resolves.toEqual([]);
  });

  it('does not invalidate the new account when an earlier session gets a late denial', async () => {
    browser();
    const previous = delayedResponse(), current = delayedResponse();
    const fetcher = stubFetch((_url, call) => call === 0 ? previous.response : current.response);
    const denied = apiRequest('/diagnostics/sessions?studentId=one');
    setAuthToken('');
    const fresh = loadLearners();
    previous.finish(reply(null, 403));
    await expect(denied).rejects.toMatchObject({ status: 403 });
    current.finish(reply(rows));
    await expect(fresh).resolves.toEqual(rows);
    await expect(loadLearners()).resolves.toEqual(rows);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('checks identity on restored pages and refreshes reads on reconnect without probing the model', async () => {
    const host = browser();
    vi.resetModules();
    await import('../../../web/lib/session-user');
    const { loadLearners: load } = await import('../../../web/lib/learners');
    const fetcher = stubFetch((url, call) => url.endsWith('/auth/me') ? reply({ id: 'user-b', role: 'parent', displayName: 'B', principal: 'b' }) : reply(call));
    expect(await load()).toBe(0);
    host.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
    expect(await load()).toBe(0);
    host.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    expect(String(fetcher.mock.calls[1][0])).toMatch(/\/auth\/me$/);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(await load()).toBe(2);
    host.dispatchEvent(new Event('online'));
    expect(await load()).toBe(3);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('binds the confirmed actor to private reads and writes without overriding recovery or authentication', async () => {
    browser();
    vi.resetModules();
    const { refreshSessionUser } = await import('../../../web/lib/session-user');
    const { apiRequest: request } = await import('../../../web/lib/api');
    const { sharedRequest: shared } = await import('../../../web/lib/shared-resource');
    const fetcher = stubFetch(url => url.endsWith('/auth/me')
      ? reply({ id: 'confirmed', role: 'parent', displayName: 'A', principal: 'a' }) : reply(rows));
    await refreshSessionUser();
    await shared('/learning/students');
    await shared('/ai/model-status');
    await request('/students', { method: 'POST', body: '{}' });
    await request('/ai/assistant/history', { headers: new Headers({ 'x-study-actor': 'original' }) });
    await request('/learning/students', {}, 'alternate-token');
    await request('/learning/students', { headers: { authorization: 'Bearer alternate' } });
    await request('/auth/me');
    await request('/auth/login', { method: 'POST', body: '{}' });
    const headers = fetcher.mock.calls.map(([, options]) => new Headers(options?.headers));
    expect(headers.map(h => h.get('X-Study-Actor'))).toEqual([null, 'confirmed', 'confirmed', 'confirmed', 'original', null, null, null, null]);
    expect(headers[5].get('Authorization')).toBe('Bearer alternate-token');
    expect(headers[6].get('Authorization')).toBe('Bearer alternate');
  });

  it('keeps the confirmed owner for multipart uploads, range reads and legacy cookie or current-token clients', async () => {
    browser();
    vi.resetModules();
    const { bindRequestActor, apiResponse, apiRequest: request, setAuthToken: signIn } = await import('../../../web/lib/api');
    const check = vi.fn();
    bindRequestActor('A', check);
    const fetcher = stubFetch((_url, index) => index === 1 ? new Response('abc', { status: 206 }) : reply(rows, index === 4 ? 403 : 200));
    const data = new FormData();
    data.set('file', new Blob(['三天的记录']), 'reading.txt');
    await apiResponse('/learning/source-courses/materials/text-file', { method: 'POST', body: data });
    const partial = await apiResponse('/learning/projects/fixture', { headers: { Range: 'bytes=0-2' } });
    expect(partial.status).toBe(206);
    expect(await partial.text()).toBe('abc');
    await request('/students', { method: 'POST', body: '{}' }, null);
    signIn('session-value');
    bindRequestActor('B', check);
    await request('/learning/students', {}, 'session-value');
    const refused = await apiResponse('/ai/speech/transcriptions', { method: 'POST', body: data });
    expect(refused.status).toBe(403);
    expect(check).toHaveBeenCalledTimes(1);
    const headers = fetcher.mock.calls.map(([, options]) => new Headers(options?.headers));
    expect(headers.map(h => h.get('X-Study-Actor'))).toEqual(['A', 'A', 'A', 'B', 'B']);
    expect(headers[0].has('Content-Type')).toBe(false);
    expect(headers[1].get('Range')).toBe('bytes=0-2');
    expect(headers[2].get('Content-Type')).toBe('application/json');
    expect(headers[4].get('Authorization')).toBe('Bearer session-value');
    expect(fetcher.mock.calls[4][1]?.body).toBe(data);
  });

  it('keeps shared reads on same-owner focus and rejects a late learner list after a cookie switch', async () => {
    const host = browser();
    vi.resetModules();
    const { refreshSessionUser } = await import('../../../web/lib/session-user');
    const { loadLearners: load } = await import('../../../web/lib/learners');
    let owner = 'first';
    const slow = delayedResponse();
    let reads = 0;
    const fetcher = stubFetch(url => url.endsWith('/auth/me')
      ? reply({ id: owner, role: 'parent', displayName: 'A', principal: 'a' })
      : ++reads === 1 ? slow.response : reply([]));
    await refreshSessionUser();
    const pending = load();
    host.dispatchEvent(new Event('focus'));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(fetcher).toHaveBeenCalledTimes(3);
    const sameOwner = load();
    expect(reads).toBe(1);
    owner = 'second';
    host.dispatchEvent(new Event('focus'));
    await new Promise(resolve => setTimeout(resolve, 0));
    slow.finish(reply(rows));
    await Promise.all([pending, sameOwner].map(result => expect(result).rejects.toMatchObject({ name: 'AbortError' })));
    await expect(load()).resolves.toEqual([]);
    expect(new Headers(fetcher.mock.calls.at(-1)?.[1]?.headers).get('X-Study-Actor')).toBe('second');
  });
});
