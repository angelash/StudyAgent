'use strict';
// Run from the repository root. Only the database this tool owns can be selected.
// node scripts/qa/verify-learning-load.cjs --smoke check01 [sqlite|postgres|both] [--qa-build]
// node scripts/qa/verify-learning-load.cjs --measure before both --qa-build
// Repeat with a NEW label for the comparison. Identical seed copies are used per driver.
// --qa-build resolves API + contracts + config from data/qa/learning-load/build/.
// The smoke check uses two families. Each full wave has distinct family accounts.
// Never include the pg/, private/ or work/ directories in an evidence bundle.
const fs = require('node:fs');
const path = require('node:path');
const { fork } = require('node:child_process');
const { registerHooks } = require('node:module');
const { performance } = require('node:perf_hooks');
const { randomBytes, randomUUID, createHash } = require('node:crypto');
const os = require('node:os');
const { validateLocation, start, base, isLocalDatabase } = require('./owned-performance-postgres.cjs');
const storage = path.join(base, 'private'), evidence = path.join(base, 'results'), work = path.join(base, 'work');
const round = value => Number(value.toFixed(2));
const ms = () => performance.now();
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const nonce = () => randomBytes(6).toString('hex');
const write = (file, obj) => fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
function check(value, code) {
  if (!value) { const error = new Error(code); error.fixture = code; throw error; }
}
function fault(error) {
  const line = error.stack?.split('\n').find(entry => entry.includes('verify-learning-load.cjs:') &&
    !entry.trimStart().startsWith('at check '))?.match(/\.cjs:(\d+)/)?.[1];
  return { code: error.fixture ?? (/^[A-Z0-9_]{3,45}$/.test(error.code ?? '') ? error.code : 'operation_failed'), line: Number(line) || null };
}
function stats(times) {
  const a = Array.from(times).sort((x, y) => x - y);
  if (!a.length) return { samples: 0 };
  const p = f => round(a[Math.ceil(a.length * f) - 1]);
  return { samples: a.length, p50Ms: p(.5), p95Ms: p(.95), maxMs: p(1), totalMs: round(a.reduce((x,y) => x + y, 0)) };
}
function buildPath(isolated) {
  const build = isolated ? path.join(base, 'build') : path.resolve('apps/api/dist');
  const api = path.join(build, 'apps/api/src');
  validateLocation(api);
  for (const file of ['app.module', 'infrastructure/domain-database', 'infrastructure/in-memory-store.service']) {
    check(fs.existsSync(path.join(api, file + '.js')), 'api_build_missing');
  }
  if (isolated) registerHooks({ resolve(specifier, context, next) {
    if (['@study-agent/contracts', '@study-agent/config'].includes(specifier)) {
      const entry = path.join(build, 'packages', specifier.split('/')[1], 'src/index.js');
      validateLocation(entry);
      return next(entry, context);
    }
    return next(specifier, context);
  } });
  return api;
}
const fixtureSizes = {
  smoke: { levels: [2], unrelatedStudents: 10, unrelatedResponses: 40, reads: 1 },
  full: { levels: [1, 10, 30], unrelatedStudents: 1000, unrelatedResponses: 20000, reads: 3 },
};
function envFor(data, driver, url) {
  const env = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'COMSPEC', 'LANG', 'LC_ALL', 'PATHEXT'])
    if (process.env[key]) env[key] = process.env[key];
  return { ...env, HOME: data, USERPROFILE: data, TEMP: data, TMP: data, TMPDIR: data,
    NODE_ENV: 'development', STUDY_STORAGE: driver, STUDY_DATA_DIR: data, STUDY_ASSET_ROOT: data,
    STUDY_WORKER_ENABLED: 'false', STUDY_REGISTRATION: 'open', XIAOJIU_CHAT_ENABLED: 'false',
    STUDY_PDF_STRUCTURE_MODEL: 'false', STUDY_GESP_CODE_RUNNER: 'disabled', CODEX_HOME: path.join(data, 'no-external-model'),
    ...(url ? { DATABASE_URL: url } : {}) };
}

// The observer runs independently of the Nest event loop. Only database-specific aggregate counts are collected.
async function execute(opts, client, url) {
  const child = fork(__filename, ['--child'], { windowsHide: true, env: envFor(opts.data, opts.driver, url),
    execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  let phase = 'startup', answer, failure, pending, observerError = false;
  const observation = {};
  const interval = client && opts.phase === 'measure' ? setInterval(() => {
    if (pending) return;
    const point = observation[phase] ??= { samples: 0, blockedSamples: 0, waitingBackendsSum: 0, peakWaiting: 0, maxActive: 0 };
    pending = client.sampling(opts.name).then(row => {
      point.samples++;
      point.maxActive = Math.max(point.maxActive, row.active);
      point.peakWaiting = Math.max(point.peakWaiting, row.waiting);
      point.waitingBackendsSum += row.waiting;
      if (row.waiting) point.blockedSamples++;
    }).catch(() => { observerError = true; }).finally(() => { pending = undefined; });
  }, 20) : null;
  const done = new Promise(resolve => {
    child.on('message', msg => {
      if (msg.phase) phase = msg.phase;
      if (msg.data) answer = msg.data;
      if (msg.failure) failure = msg.failure;
    });
    child.on('error', () => { failure = { code: 'child_not_available' }; });
    child.once('exit', code => resolve(code));
  });
  child.send(opts);
  const exit = await done;
  clearInterval(interval);
  if (pending) await pending;
  const activity = interval && { nominalIntervalMs: 20, source: 'pg_stat_activity.wait_event_type=Lock', observation, observerError };
  if (failure || exit !== 0 || !answer || observerError) {
    const brief = failure ?? { code: observerError ? 'lock_observer_failed' : 'child_failed', phase, exit };
    if (activity) brief.postgresActivity = activity;
    throw Object.assign(new Error('child_failed'), { brief });
  }
  if (activity) answer.postgresActivity = activity;
  return answer;
}
async function main() {
  const [, , mode, label, selected = 'both', build] = process.argv;
  check(['--smoke', '--measure'].includes(mode) && /^[a-zA-Z0-9_-]{1,48}$/.test(label ?? '') &&
    !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(label) &&
    ['sqlite', 'postgres', 'both'].includes(selected) && (!build || build === '--qa-build') && process.argv.length <= 6, 'bad_arguments');
  check(read(path.resolve('package.json')).name === 'study-agent', 'not_repository_root');
  for (const folder of [base, storage, work, evidence]) {
    validateLocation(folder);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  }
  const tier = mode === '--smoke' ? 'smoke' : 'full', size = fixtureSizes[tier];
  const options = { tier, size, isolated: build === '--qa-build' };
  const report = { version: 1, label, at: new Date().toISOString(), ...options,
    runtime: { platform: process.platform, node: process.version, cpu: os.cpus()[0]?.model, cores: os.cpus().length },
    method: 'Loopback Nest HTTP, one API process and one real classroom worker with a fixed in-memory model reply. Scored dont_know submissions predate completion. No automatic HTTP retries.',
    scriptSha256: hash(Buffer.concat([__filename, require.resolve('./owned-performance-postgres.cjs')].map(file => fs.readFileSync(file)))),
    limits: 'Fresh process on a seeded copy, no OS cache flush. RSS is the API child only. Acquisition timings include dispatch/round-trip overhead. Lock samples can miss short waits.',
    scenarios: [], passed: false };
  const file = path.join(evidence, label + '.json');
  check(!fs.existsSync(file), 'label_already_used');
  const lock = path.join(base, 'load.lock');
  write(lock, { pid: process.pid, label });
  let pg;
  try {
    for (const driver of (selected === 'both' ? ['sqlite', 'postgres'] : [selected])) {
      report.inProgress = driver;
      if (driver === 'postgres') pg = await start();
      const prefix = 'perf_' + tier + '_', key = driver + '-' + tier, info = path.join(storage, key + '.json');
      validateLocation(info);
      if (!fs.existsSync(info)) {
        const id = nonce(), name = prefix + 'seed_' + id, data = path.join(storage, key + '-' + id);
        fs.mkdirSync(data, { mode: 0o700 });
        const seed = await execute({ ...options, phase: 'seed', driver, data, name }, pg, pg && await pg.database(name));
        write(info, { name, id, ...seed });
      }
      const seed = read(info);
      check(/^[a-f0-9]{12}$/.test(seed.id) && seed.name === prefix + 'seed_' + seed.id && seed.rows === size.levels.reduce((a,b) => a+b), 'invalid_fixture');
      const source = path.join(storage, key + '-' + seed.id), data = path.join(work, key + '-' + nonce());
      validateLocation(source);
      validateLocation(path.join(source, 'sessions.local'));
      fs.mkdirSync(data, { mode: 0o700 });
      const name = prefix + 'run_' + nonce();
      if (driver === 'sqlite') {
        const sourceFile = path.join(source, 'study-agent.sqlite3');
        validateLocation(sourceFile);
        check(!fs.existsSync(sourceFile + '-wal'), 'seed_has_wal');
        fs.copyFileSync(sourceFile, path.join(data, 'study-agent.sqlite3'), fs.constants.COPYFILE_EXCL);
      }
      const url = pg && await pg.database(name, seed.name);
      const result = await execute({ ...options, phase: 'measure', driver, data, name, source }, pg, url);
      const scenario = { driver, databaseVersion: pg?.version ?? result.sqliteVersion, seed, ...result };
      report.scenarios.push(scenario);
      console.log(JSON.stringify({ driver, label, coldMs: result.cold.startToReadyMs, functionalPassed: result.functionalPassed }));
      if (pg) await pg.remove(name);
      validateLocation(data);
      check(path.dirname(data) === work && /^([a-z]+)-(smoke|full)-[a-f0-9]{12}$/.test(path.basename(data)), 'unexpected_work_path');
      fs.rmSync(data, { recursive: true, force: true });
    }
    delete report.inProgress;
    report.passed = true;
  } catch (error) { report.failure = error.brief ?? fault(error); }
  finally {
    try { if (pg) await pg.stop(); } catch (error) { report.passed = false; report.stopFailure = fault(error); }
    report.finishedAt = new Date().toISOString();
    write(file, report);
    fs.unlinkSync(lock);
  }
  if (!report.passed) { console.error(JSON.stringify(report.failure ?? report.stopFailure)); process.exitCode = 1; }
}

function observeLocks(api, driver) {
  // Separate queue/statement timings from server-side observations. No query text or arguments are logged.
  const records = { sqliteQueue: [], sqliteBeginImmediate: [], postgresForUpdate: [], postgresAdvisory: [] };
  if (driver === 'sqlite') {
    const queue = require(path.join(api, 'infrastructure/sqlite-serialization.js'));
    const serialize = queue.serializeSqlite;
    queue.serializeSqlite = function(key, action) {
      const start = ms();
      return serialize(key, () => { records.sqliteQueue.push(ms() - start); return action(); });
    };
    const db = require('node:sqlite').DatabaseSync.prototype, exec = db.exec;
    db.exec = function(sql) {
      if (sql !== 'BEGIN IMMEDIATE') return exec.call(this, sql);
      const start = ms();
      try { return exec.call(this, sql); } finally { records.sqliteBeginImmediate.push(ms() - start); }
    };
  } else {
    const client = require('pg').Client.prototype, original = client.query;
    client.query = function(...args) {
      const sql = typeof args[0] === 'string' ? args[0] : '';
      const key = /FOR UPDATE\b/i.test(sql) ? 'postgresForUpdate' : /pg_advisory_xact_lock/i.test(sql) ? 'postgresAdvisory' : null;
      if (!key || typeof args.at(-1) === 'function') return original.apply(this, args);
      const start = ms();
      return original.apply(this, args).finally(() => records[key].push(ms() - start));
    };
  }
  return () => Object.fromEntries(Object.entries(records).map(([key, values]) => [key, stats(values.splice(0))]));
}

async function bench(opts) {
  const { size, driver, source, data, phase, name, tier } = opts;
  check(['seed','measure'].includes(phase) && ['smoke','full'].includes(tier) &&
    ['sqlite','postgres'].includes(driver) && JSON.stringify(size) === JSON.stringify(fixtureSizes[tier]), 'bad_child_arguments');
  const origin = phase === 'seed' ? storage : work;
  const scoped = value => new RegExp('^' + driver + '-' + tier + '-[a-f0-9]{12}$').test(path.basename(value));
  check(path.dirname(data) === origin && scoped(data) && data === process.env.STUDY_DATA_DIR && driver === process.env.STUDY_STORAGE, 'bad_scratch_directory');
  check(phase === 'seed' ? !source : path.dirname(source) === storage && scoped(source), 'bad_seed_directory');
  check(driver === 'postgres' ? isLocalDatabase(name, process.env.DATABASE_URL) : !process.env.DATABASE_URL, 'unexpected_database');
  validateLocation(data);
  let stage = 'startup', app;
  const setStage = name => { stage = name; process.send({ phase: name }); };
  const result = { functionalPassed: false, waves: [], automaticHttpRetries: 0 };
  let peakRss = process.memoryUsage.rss();
  const sampler = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage.rss()); }, 25);
  const memory = () => ({ maxRssKiB: process.resourceUsage().maxRSS, sampledPeakRssBytes: peakRss, ...process.memoryUsage() });
  try {
    const api = buildPath(opts.isolated);
    const storageCode = ['domain-database', 'in-memory-store.service', 'task-repository']
      .map(name => fs.readFileSync(path.join(api, 'infrastructure', name + '.js')));
    result.storageBuildSha256 = hash(Buffer.concat(storageCode));
    const locks = observeLocks(api, driver);
    require('reflect-metadata');
    const { NestFactory } = require('@nestjs/core');
    const request = require('supertest');
    const { AppModule } = require(path.join(api, 'app.module.js'));
    const { InMemoryStoreService } = require(path.join(api, 'infrastructure/in-memory-store.service.js'));
    const { AuthService } = require(path.join(api, 'modules/auth/auth.service.js'));
    const { XiaojiuChatService } = require(path.join(api, 'modules/ai/xiaojiu-chat.service.js'));
    const { ClassroomTurnWorkerService } = require(path.join(api, 'modules/learning/classroom-turn-worker.service.js'));
    const imported = ms();
    app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    const store = app.get(InMemoryStoreService), auth = app.get(AuthService);
    const worker = app.get(ClassroomTurnWorkerService), chat = app.get(XiaojiuChatService);
    check(store.persistence.durable && store.persistence.driver === driver, 'wrong_backend');
    const ready = ms();
    result.cold = { startToReadyMs: round(ready), importAndLaunchMs: round(imported), nestAndDatabaseMs: round(ready - imported),
      storage: store.storageDiagnostics, locks: locks(), memory: memory() };
    if (driver === 'sqlite') result.sqliteVersion = process.versions.sqlite;
    async function call(actor, method, route, body, expected = method === 'post' ? 201 : 200) {
      let query = request(app.getHttpServer())[method]('/api' + route).set('Authorization', 'Bearer ' + actor.token).timeout(180000);
      if (body !== undefined) query = query.send(body);
      const response = await query;
      if (response.status !== expected) {
        const kind = route.split('/').filter(Boolean).at(-1);
        const resource = ['sessions','complete','students','responses','draft','learning-scope','report','overview','turns'].includes(kind) ? kind : 'record';
        check(false, [method, resource, 'http', response.status].join('_'));
      }
      if (expected < 400) check(response.body.error === null && response.body.data !== undefined, 'response_envelope');
      return response.body.data;
    }
    const total = size.levels.reduce((a,b) => a+b), atom = 'foundation:math:multiplydigits';
    if (phase === 'seed') {
      setStage('prepare_synthetic_families');
      const families = [];
      for (let i = 0; i < total; i++) {
        const actor = await store.transaction(() => auth.register({ principal: 'perf-study-parent-' + i + '@local.test',
          credential: 'Perf-' + randomUUID() }, 'fixture-' + i));
        const { profile } = await call(actor, 'post', '/students', { nickname: '合成孩子' + i, grade: 3, preferredSessionMinutes: 15,
          defaultVersionMap: { math: 'original', chinese: '', english: '' } });
        const studentId = profile.id;
        await call(actor, 'put', '/students/' + studentId + '/learning-scope', { subject: 'math', grade: 3, term: 'upper',
          textbookVolumeId: null, textbookVersion: '原创能力路径', learnedAtomIds: [atom], currentAtomId: atom, minutesPerSession: 15 });
        const session = await call(actor, 'post', '/diagnostics/sessions', { studentId, subject: 'math', intent: 'baseline',
          maxItems: 4, includePrerequisites: false });
        check(session.items.length >= 2 && session.items.length <= 4, 'session_size');
        const assessment = '/diagnostics/sessions/' + session.id;
        for (const item of session.items) {
          await call(actor, 'patch', assessment + '/items/' + item.id + '/draft', { answer: 0 });
          const receipt = await call(actor, 'post', assessment + '/responses', { itemId: item.id,
            disposition: 'dont_know', elapsedMs: 1234, requestKey: randomUUID() });
          check(receipt.saved && receipt.status === 'scored' && !receipt.idempotent, 'response_not_scored');
        }
        const classroom = await call(actor, 'post', '/learning/classroom/sessions', { lessonId: 'soc-5-1-1', useCurrentVersion: true });
        const lesson = '/learning/classroom/sessions/' + classroom.id, stepId = classroom.lesson.steps[0].id;
        const presentationVersion = classroom.presentation.version, unitId = classroom.presentation.tracks[stepId].units[0].id;
        await call(actor, 'patch', lesson, { expectedRevision: classroom.revision, cursor: 0, revealed: 1, presentationVersion, unitId });
        const command = { requestKey: randomUUID(), message: '用新例子解释这个条件。', modelId: 'deepseek-v4-flash', intent: 'example',
          contentFingerprint: classroom.contentFingerprint, stepId, sentenceCursor: 0, presentationVersion, unitId };
        families.push({ token: actor.token, studentId, assessment, sessionId: session.id, itemCount: session.items.length, lesson, command });
      }
      setStage('prepare_unrelated_records');
      await store.transaction(() => {
        for (let i = 0; i < size.unrelatedStudents; i++) store.append('students', { id: 'background-student-' + i,
          userId: 'background-user-' + i, nickname: '合成规模档案', grade: 3, preferredSessionMinutes: 15,
          defaultVersionMap: { math: 'original', chinese: '', english: '' } });
        for (let i = 0; i < size.unrelatedResponses; i++) store.append('diagnosticResponses', { id: 'background-response-' + i,
          studentId: 'background-student-' + (i % size.unrelatedStudents), sessionId: 'background-session-' + (i % (size.unrelatedStudents * 2)),
          benchmarkPayload: '仅作并发与隔离检查的合成存储记录。'.repeat(28) });
      });
      write(path.join(data, 'sessions.local'), families);
      const counts = await store.requestContext(() => Object.fromEntries(['questions','students','diagnosticResponses','classroomSessions']
        .map(collection => [collection, store.inspect(collection).length])));
      return { rows: families.length, counts, preparationMs: round(ms()), fixtureFingerprint: hash(JSON.stringify(families.map(f => f.sessionId))) };
    }
    const families = read(path.join(source, 'sessions.local'));
    check(families.length === total && new Set(families.map(f => f.studentId)).size === total, 'invalid_actors');
    async function overview(f) {
      const body = await call(f, 'get', '/learning/overview');
      check(body.children.length === 1 && body.children[0].id === f.studentId && body.children[0].subjects.length >= 3, 'overview_isolation');
    }
    function verifyReport(f, report) {
      check(report.sessionId === f.sessionId && report.rawScore === 0 && report.estimates.length > 0 &&
        report.estimates.every(e => e.status !== 'secure'), 'report_mismatch');
    }
    let invocations = 0, offset = 0;
    chat.reply = async () => { invocations++; return { reply: '先列出可以核对的条件，再逐一比较。', modelName: 'Synthetic classroom model' }; };
    setStage('first_overview');
    const begin = ms();
    await overview(families[0]);
    result.firstOverview = { elapsedMs: round(ms() - begin), locks: locks() };
    for (const count of size.levels) {
      const actors = families.slice(offset, offset + count), turnCount = invocations;
      offset += count;
      const wave = { concurrency: count, phases: [] };
      result.waves.push(wave);
      let current;
      async function measure(name, action) {
        const start = ms();
        try { return await action(); }
        finally { (current[name] ??= []).push(ms() - start); }
      }
      async function all(jobs) {
        try { await Promise.all(jobs); }
        catch (first) { await Promise.allSettled(jobs); throw first; }
      }
      async function group(name, fn) {
        setStage(count + '/' + name);
        const started = ms(), before = store.storageDiagnostics;
        current = {};
        try { await fn(); }
        finally {
          const delta = Object.fromEntries(Object.entries(store.storageDiagnostics).map(([k, v]) => [k, v - (before[k] || 0)]));
          const timing = Object.fromEntries(Object.entries(current).map(([key, values]) => [key, stats(values)]));
          wave.phases.push({ name, elapsedMs: round(ms() - started), timing, storageDelta: delta, locks: locks(), memory: memory() });
        }
      }
      async function reads(metric, fn) {
        for (let n=0; n < size.reads; n++) await all(actors.map(f => measure(metric, () => fn(f))));
      }
      await group('warm_overview', () => reads('overview', overview));
      await group('enqueue', () => all(actors.map(f => measure('turnPost', async () => {
        f.turn = await call(f, 'post', f.lesson + '/turns', f.command);
        check(f.turn.status === 'queued', 'turn_not_queued');
      }))));
      await group('mixed', () => all([
        ...actors.map(f => measure('complete', async () => {
          const report = await call(f, 'post', f.assessment + '/complete', {});
          verifyReport(f, report);
        }).then(() => measure('report', async () => verifyReport(f, await call(f, 'get', f.assessment + '/report'))))),
        (async () => {
          for (let n = 0; n < count; n++) await measure('worker', async () => check(await worker.runNext(), 'worker_idle'));
        })(),
      ]));
      await group('warm_report', () => reads('report', async f => verifyReport(f, await call(f, 'get', f.assessment + '/report'))));
      await group('post_assessment_overview', () => reads('overview', overview));
      setStage(count + '/integrity');
      check(invocations - turnCount === count && !(await worker.runNext()), 'unexpected_worker_count');
      const queue = [], totalTimes = [];
      for (const f of actors) {
        const turn = await call(f, 'get', f.lesson + '/turns/' + f.turn.id);
        check(turn.status === 'completed' && turn.task.state === 'succeeded', 'turn_incomplete');
        check((await call(f, 'post', f.lesson + '/turns', f.command)).id === f.turn.id, 'turn_replay');
        check((await call(f, 'get', f.lesson)).messages.length === 2, 'duplicate_reply');
        verifyReport(f, await call(f, 'post', f.assessment + '/complete', {}));
        const other = families[(families.indexOf(f) + 1) % total];
        await call(other, 'get', f.assessment + '/report', undefined, 403);
        await store.requestContext(async () => {
          const match = { sessionId: f.sessionId };
          check(store.select('diagnosticReports', match).length === 1, 'duplicate_report');
          check(store.select('diagnosticDrafts', match).length === 0, 'stale_draft');
          const answers = store.select('diagnosticResponses', match);
          check(answers.length === f.itemCount && answers.every(a => a.studentId === f.studentId) &&
            new Set(answers.map(a => a.itemId)).size === f.itemCount, 'missing_or_duplicate_answers');
          const record = store.find('classroomTurns', { id: f.turn.id }), task = await store.tasks.get(record.taskId);
          check(task.state === 'succeeded' && task.attempts === 1 && task.generation === 1 && !task.leaseToken, 'worker_repeated');
          totalTimes.push(Date.parse(task.updatedAt) - Date.parse(task.createdAt));
          const claims = (await store.tasks.history(record.taskId)).filter(event => event.action === 'claimed');
          check(claims.length === 1 && Number.isFinite(claims[0].detail?.queueWaitMs), 'missing_claim_history');
          queue.push(claims[0].detail.queueWaitMs);
        });
      }
      wave.integrity = { repeatedSubmissionIdempotent: true, answersChecked: actors.reduce((n,f) => n + f.itemCount, 0),
        crossAccountReportDenied: count, workersSucceededOnce: invocations - turnCount,
        taskQueueWait: stats(queue), taskEndToEnd: stats(totalTimes) };
      locks();
    }
    result.finalStorage = store.storageDiagnostics;
    result.memory = memory();
    result.functionalPassed = true;
    return result;
  } catch (error) { throw Object.assign(error, { brief: { phase: stage, ...fault(error), partial: result } }); }
  finally {
    clearInterval(sampler);
    if (app) await app.close();
  }
}
if (process.argv[2] === '--child' && process.send) process.once('message', opts => {
  bench(opts).then(data => process.send({ data }), error => { process.exitCode = 1; process.send({ failure: error.brief ?? fault(error) }); });
});
else main().catch(error => { console.error(JSON.stringify(fault(error))); process.exitCode = 1; });
