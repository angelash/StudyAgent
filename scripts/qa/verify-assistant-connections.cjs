// End to end against a compiled Nest API and the built plugin. No external requests or desktop profile.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const root = path.resolve(__dirname, '../..');
const runtime = path.resolve(process.cwd());
const load = require('node:module').createRequire(path.join(runtime, 'package.json'));
const api = file => load('./apps/api/dist/apps/api/src/' + file + '.js');
const dir = path.join(root, 'data/qa/assistant-connection-runs');
fs.mkdirSync(dir, { recursive: true });
const run = fs.mkdtempSync(path.join(dir, 'synthetic-'));
const project = path.join(run, 'StudyAgent');
fs.mkdirSync(project);
const key = 'SYNTHETIC-' + randomUUID();
Object.assign(process.env, {
  HOME: run, USERPROFILE: run, STUDY_DATA_DIR: path.join(run, 'runtime'), STUDY_ASSET_ROOT: path.join(run, 'assets'),
  STUDY_STORAGE: 'sqlite', STUDY_REGISTRATION: 'open', STUDY_SEED_FOUNDATION: 'false', STUDY_WORKER_ENABLED: 'false',
  STUDY_XIAOJIU_PROJECT: project, STUDY_CODEX_WEB_HOME: path.join(run, 'empty-codex'), STUDY_CODEX_WEB_COMMAND: '',
  NODE_ENV: 'development', JWT_SECRET: randomUUID() + randomUUID(), XIAOJIU_CHAT_ENABLED: 'false', STUDY_PDF_STRUCTURE_MODEL: 'false',
  STUDY_API_BASE_URL: '', DEEPSEEK_API_KEY: '', STUDY_API_KEY: '', OPENAI_API_KEY: '', MINIMAX_API_KEY: '', DATABASE_URL: '',
});
delete process.env.DATABASE_URL;
assert.equal(os.homedir(), run);
load('reflect-metadata');
const request = load('supertest');
const { NestFactory } = load('@nestjs/core');
const calls = [];
let hostTurn;
const identity = { pluginId: 'studyagent-bridge', profileId: 'test', instanceId: 'fixture' };
const host = { identity, capabilities: { async call(method, args) {
  calls.push(method);
  if (method === 'workspaces.list') return { value: [{ id: 'match', path: project, name: 'StudyAgent' }] };
  assert.equal(args.workspaceId, 'match');
  if (method === 'sessions.start') {
    assert.equal(args.hidden, false);
    assert.ok(!args.prompt);
    return { value: { sessionId: 'only-this-session' } };
  }
  assert.equal(args.sessionId, 'only-this-session');
  if (method === 'sessions.send') {
    assert.equal(args.message, '请只回答 17 加 25 的结果。');
    hostTurn = randomUUID();
    return { value: { turnId: hostTurn } };
  }
  if (method === 'sessions.read') return { value: { status: 'idle', turns: [
    { turnId: hostTurn, status: 'completed', output: '答案是 42。' },
  ] } };
  throw Error('unexpected host request');
} } };
let apiCalls = 0, app;
global.fetch = async (url, options) => {
  assert.equal(String(url), 'https://api.deepseek.com/chat/completions');
  assert.ok(options.headers.Authorization === 'Bearer ' + key);
  const payload = JSON.parse(options.body);
  assert.equal(payload.model, 'deepseek-flash');
  assert.ok(!options.body.includes('17 加 25'));
  apiCalls++;
  return Response.json({ choices: [{ message: { content: JSON.stringify({ reply: '一半是二分之一。' }) }, finish_reason: 'stop' }] });
};
async function main() {
  app = await NestFactory.create(api('app.module').AppModule, { logger: false, abortOnError: false });
  app.setGlobalPrefix('api');
  await app.init();
  const worker = app.get(api('modules/ai/assistant-turn-worker.service').AssistantTurnWorkerService);
  const http = async (actor, method, route, body, expected = method === 'get' ? 200 : 201, target = actor?.user.id) => {
    let q = request(app.getHttpServer())[method]('/api' + route);
    if (actor) q = q.set('Authorization', 'Bearer ' + actor.token).set('X-Study-Actor', target);
    if (body) q = q.send(body);
    const res = await q;
    assert.equal(res.status, expected, route + ' unexpected status ' + res.status);
    assert.ok(!JSON.stringify(res.body).includes(key));
    return res.body.data;
  };
  const register = () => http(null, 'post', '/auth/register', { principal: randomUUID() + '@local.test', credential: randomUUID() });
  const owner = await register(), other = await register();
  const get = route => http(owner, 'get', route);
  const post = (route, body, expected) => http(owner, 'post', route, body, expected);
  const connections = '/ai/assistant/connections';
  const initial = await get(connections);
  assert.equal(initial.paired, false);
  const bind = code => execFileSync(process.execPath, [path.join(root, 'scripts/operations/bind-ai-desktop.cjs'), code], { stdio: 'pipe' });
  bind(initial.pairCode);
  const { activate } = await import(pathToFileURL(path.join(root, 'scripts/xiaojiu-plugin/dist/server/index.mjs')).href);
  const plugin = await activate(host);
  const ui = (name, args = {}) => plugin['bridge.' + name](args, { ...identity, callerType: 'ui', callerPluginId: identity.pluginId });
  assert.equal((await get(connections)).plugin, 'ready');
  assert.equal((await http(other, 'get', connections)).paired, false);
  await http(owner, 'post', connections + '/deepseek', { key }, 403, other.user.id);
  await post(connections + '/deepseek', { key, baseUrl: 'https://example.invalid' }, 400);
  assert.equal((await post(connections + '/deepseek', { key })).configured, true);
  assert.equal((await http(other, 'get', connections)).api, false);
  const s = await post('/ai/assistant/sessions', { userRole: 'parent', studentId: null, pageContext: 'studio', subject: null });
  const base = '/ai/assistant/sessions/' + s.id;
  const { contextVersion } = await get(base + '/context');
  async function queue(modelId, message) {
    const command = { contextVersion, requestKey: randomUUID(), modelId, message };
    const turn = await post(base + '/turns', command);
    assert.equal(turn.status, 'queued');
    assert.equal((await post(base + '/turns', command)).id, turn.id);
    return turn.id;
  }
  async function project(accept) {
    const id = await queue('personal-xiaojiu', '请只回答 17 加 25 的结果。');
    const count = calls.length;
    const started = worker.runNext();
    let pending;
    for (let i = 0; i < 120 && !pending; i++) { pending = (await ui('preview')).pending; if (!pending) await delay(80); }
    assert.ok(pending);
    assert.equal(calls.length, count);
    await ui(accept ? 'accept' : 'reject', { id: pending.id, proof: pending.proof });
    await started;
    const result = await get(base + '/turns/' + id);
    assert.equal(result.status, accept ? 'completed' : 'failed');
    if (!accept) assert.equal(result.task.errorCode, 'assistant_plugin_declined');
  }
  await project(true);
  await project(true);
  await project(false);
  assert.equal(calls.filter(m => m === 'sessions.start').length, 1);
  assert.equal(calls.filter(m => m === 'sessions.send').length, 2);
  const id = await queue('personal-deepseek', '一半怎么表示？');
  await worker.runNext();
  assert.equal((await get(base + '/turns/' + id)).status, 'completed');
  const messages = await get(base + '/messages');
  assert.equal(messages.length, 6);
  assert.equal(messages[1].content, '答案是 42。');
  assert.equal(messages[1].source, 'xiaojiu');
  assert.equal(messages[5].content, '一半是二分之一。');
  assert.equal(messages[5].source, 'direct-api');
  assert.equal(apiCalls, 1);
  await post(connections + '/deepseek', { key: null });
  assert.equal((await get(connections)).api, false);
  bind('off');
  assert.equal((await get(connections)).paired, false);
  const summary = { at: new Date(), mockHost: true, mockDeepSeek: true, networkCalls: 0, visibleSessions: 1,
    approved: 2, declined: 1, savedMessages: messages.length, apiCalls, replayDeduplication: true, crossAccountIsolation: true, cleared: true };
  fs.writeFileSync(path.join(run, 'receipt.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary));
}
main().catch(error => { console.error(error.message, error.stack?.split('\n').find(line => line.includes('verify-assistant-connections'))); process.exitCode = 1; })
  .finally(async () => app?.close());
