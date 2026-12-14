'use strict';
// Reads completed local evidence only. One label validates and summarizes, two labels compare matching runs.
// node scripts/qa/compare-learning-load.cjs before after
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { validateLocation, base } = require('./owned-performance-postgres.cjs');
const round = n => Number(n.toFixed(2));
const sum = values => values.reduce((a,b) => a+b,0);
function ensure(ok, code) { if (!ok) throw Object.assign(new Error(code), { code }); }
function read(label) {
  ensure(/^[a-zA-Z0-9_-]{1,48}$/.test(label) && !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(label), 'invalid_label');
  const file = path.join(base,'results',label+'.json');
  validateLocation(file);
  const r = JSON.parse(fs.readFileSync(file,'utf8'));
  ensure(r.label === label && r.passed === true && r.version === 1 && ['smoke','full'].includes(r.tier), 'missing_or_failed_report');
  ensure(r.scenarios.length > 0 && new Set(r.scenarios.map(s=>s.driver)).size === r.scenarios.length, 'invalid_driver_set');
  return r;
}
function percentile(metric, n) {
  ensure(metric.samples === n && Number.isFinite(metric.p95Ms) && metric.p95Ms >= 0, 'unexpected_sample_count');
  return metric.p95Ms;
}
function summarize(s, size) {
  ensure(s.functionalPassed && s.automaticHttpRetries === 0 && ['sqlite','postgres'].includes(s.driver), 'functional_check_failed');
  ensure(isDeepStrictEqual(s.waves.map(w=>w.concurrency),size.levels) && s.seed.rows === sum(size.levels), 'unexpected_concurrency');
  ensure(s.seed.counts.students === size.unrelatedStudents + s.seed.rows && s.seed.counts.classroomSessions === s.seed.rows &&
    s.seed.counts.diagnosticResponses === size.unrelatedResponses + sum(s.waves.map(w=>w.integrity.answersChecked)), 'wrong_fixture_size');
  const resources = { coldStartMs:s.cold.startToReadyMs, firstOverviewMs:s.firstOverview.elapsedMs,
    peakRssMiB:round(s.memory.maxRssKiB/1024), coldRows:s.cold.storage.snapshotRowsLoaded, conflicts:s.finalStorage.conflicts,
    rowsAfterCold:s.finalStorage.snapshotRowsLoaded - s.cold.storage.snapshotRowsLoaded };
  const waves = s.waves.map(w => {
    const n = w.concurrency, reads = n * size.reads, p = Object.fromEntries(w.phases.map(phase=>[phase.name,phase]));
    const mixed = p.mixed, ok = w.integrity;
    ensure(ok.crossAccountReportDenied === n && ok.workersSucceededOnce === n && ok.repeatedSubmissionIdempotent, 'integrity_failed');
    const p95Ms = { overview:percentile(p.warm_overview.timing.overview,reads), enqueue:percentile(p.enqueue.timing.turnPost,n),
      complete:percentile(mixed.timing.complete,n), mixedReport:percentile(mixed.timing.report,n), worker:percentile(mixed.timing.worker,n),
      report:percentile(p.warm_report.timing.report,reads), overviewAfter:percentile(p.post_assessment_overview.timing.overview,reads),
      taskQueue:percentile(ok.taskQueueWait,n), taskTotal:percentile(ok.taskEndToEnd,n) };
    const lockSamples = s.postgresActivity?.observation[n+'/mixed'];
    const mixedLock = s.driver==='postgres'
      ? { forUpdateP95Ms:mixed.locks.postgresForUpdate.p95Ms ?? null, lockSamples:lockSamples?.blockedSamples ?? 0,
          totalSamples:lockSamples?.samples ?? 0, peakWaiting:lockSamples?.peakWaiting ?? 0 }
      : { sqliteQueueP95Ms:mixed.locks.sqliteQueue.p95Ms ?? null, beginImmediateP95Ms:mixed.locks.sqliteBeginImmediate.p95Ms ?? null };
    return { n, p95Ms, mixedLock, mixedMs:mixed.elapsedMs, recordsCloned:mixed.storageDelta.recordsCloned, rowsLoaded:mixed.storageDelta.snapshotRowsLoaded };
  });
  return { resources, waves };
}
function delta(before, after) {
  return Object.fromEntries(Object.keys(before).map(k=>[k, before[k] ? round((after[k]-before[k])*100/before[k]) : null]));
}
function compare(labels) {
  ensure(labels.length > 0 && labels.length <= 2 && labels[0] !== labels[1], 'provide_one_or_two_distinct_labels');
  const [a,b] = labels.map(read);
  if (b) {
    for (const field of ['tier','isolated','size','runtime','method','scriptSha256']) ensure(isDeepStrictEqual(a[field],b[field]),'different_'+field);
    ensure(isDeepStrictEqual(a.scenarios.map(s=>s.driver),b.scenarios.map(s=>s.driver)), 'different_driver_set');
  }
  const scenarios = a.scenarios.map((s,index)=>{
    const t = b?.scenarios[index];
    const meta = { driver:s.driver, databaseVersion:s.databaseVersion, fixtureFingerprint:s.seed.fixtureFingerprint, counts:s.seed.counts };
    const before = summarize(s,a.size);
    if (!b) return { ...meta, storageBuildSha256:s.storageBuildSha256, ...before };
    ensure(isDeepStrictEqual(s.seed,t.seed) && s.databaseVersion===t.databaseVersion, 'different_seed_or_database_version');
    const after = summarize(t,b.size);
    return { ...meta, storageBuildSha256:[s.storageBuildSha256,t.storageBuildSha256], before, after,
      deltaPercent:{ resources:delta(before.resources,after.resources),
        p95Ms:before.waves.map((w,i)=>({n:w.n,...delta(w.p95Ms,after.waves[i].p95Ms)})) } };
  });
  return { labels, tier:a.tier, functionalChecksPassed:true, size:a.size, scenarios };
}
try { console.log(JSON.stringify(compare(process.argv.slice(2)),null,2)); }
catch(error) {
  console.error(JSON.stringify({ code:/^[a-z_]{1,55}$/i.test(error.code ?? '') ? error.code : 'invalid_report' }));
  process.exitCode=1;
}
