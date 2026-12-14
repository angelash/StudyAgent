import type { DiagnosticReport, DiagnosticResponse, DiagnosticSession, ReportAttemptComparison, ReportAttemptCounts } from '@study-agent/contracts';

type Attempt = { session: DiagnosticSession; report: DiagnosticReport; version: number };

// The archive and frozen question packets are the only inputs. Never compare cumulative estimates.
function inspectAttempt({ session, report }: Attempt, target: string, seen: Set<string>) {
  const rows = report.evidence.filter(row => row.studentId === session.studentId && row.sessionId === session.id && row.atomId === target)
    .sort((a,b) => a.submittedAt.localeCompare(b.submittedAt) || a.id.localeCompare(b.id));
  const counts: ReportAttemptCounts = { total: rows.length, independent: 0, helped: 0, skipped: 0, unsure: 0, exposed: 0, paired: 0, correct: 0 };
  const groups = new Map<string, DiagnosticResponse[]>();
  const definition = report.definitionContext?.origin === 'started' ? report.definitionContext.atoms.find(atom => atom.id === target) : undefined;
  const rejected = new Set([...(report.definitionContext?.incompatibleEvidenceIds ?? []), ...(report.definitionContext?.unverifiedEvidenceIds ?? [])]);
  for (const row of rows) {
    const repeated = row.priorExposure || seen.has(row.questionId);
    seen.add(row.questionId);
    if (row.hintLevel > 0) counts.helped++;
    if (row.disposition === 'skip') counts.skipped++;
    if (row.disposition === 'dont_know') counts.unsure++;
    if (repeated) counts.exposed++;
    if (repeated || row.priorExposure !== false || row.evidencePurpose || row.hintLevel !== 0 || row.disposition !== 'answered' ||
        row.status !== 'scored' || row.score === null || rejected.has(row.id)) continue;
    const item = session.itemSnapshots.find(item => item.id === row.itemId && item.questionId === row.questionId && item.atomId === target);
    const schema = session.questionSnapshots.find(item => item.id === row.questionId)?.answerSchema as { mode?: string; gradingConfig?: unknown } | undefined;
    if (!item || !item.difficulty || !schema?.mode || item.version !== row.mappingVersion || item.questionVersion !== row.questionVersion ||
        !definition?.fingerprint || row.atomDefinitionFingerprint !== definition.fingerprint || row.atomVersion !== definition.version || !row.gradingVersion) continue;
    const key = JSON.stringify([row.dimension, item.difficulty, row.gradingVersion, schema.mode, schema.gradingConfig ?? {}]);
    const group = groups.get(key) ?? [];
    group.push(row); groups.set(key, group); counts.independent++;
  }
  return { counts, groups, definition };
}

export function compareReportAttempts(source: Attempt, current: Attempt): ReportAttemptComparison | undefined {
  const origin = current.session.reportOrigin;
  if (!origin || source.session.id !== origin.sessionId || origin.version !== source.version ||
      source.session.studentId !== current.session.studentId || source.session.subject !== current.session.subject ||
      [source, current].some(({ session, report }) => session.id !== report.sessionId || session.status !== 'completed' ||
        report.status !== 'completed' || report.studentId !== session.studentId || report.subject !== session.subject)) return;
  const seen = new Set<string>();
  const before = inspectAttempt(source, origin.targetAtomId, seen), after = inspectAttempt(current, origin.targetAtomId, seen);
  const comparison: ReportAttemptComparison = {
    targetName: after.definition?.name ?? '核查目标', sourceVersion: source.version, currentVersion: current.version,
    source: before.counts, current: after.counts, reason: 'matched'
  };
  const a = source.report, b = current.report;
  if ([a, b].some(report => !report.coverage.some(row => row.atomId === origin.targetAtomId && row.role === 'target' && row.selected > 0))) comparison.reason = 'target';
  else if (!before.definition?.fingerprint || before.definition.fingerprint !== after.definition?.fingerprint ||
    after.definition.fingerprint !== origin.targetDefinitionFingerprint || before.definition.version !== after.definition.version) comparison.reason = 'definition';
  else if (!a.scopeSnapshot?.id || a.scopeSnapshot.id !== b.scopeSnapshot?.id || a.scopeSnapshot.version !== b.scopeSnapshot.version) comparison.reason = 'scope';
  else if (!a.measurementVersion || a.measurementVersion !== b.measurementVersion ||
    !a.familyIdentityVersion || a.familyIdentityVersion !== b.familyIdentityVersion) comparison.reason = 'version';
  else if (!before.counts.independent || !after.counts.independent) comparison.reason = 'independence';
  else {
    for (const [key, left] of before.groups) {
      const right = after.groups.get(key) ?? [];
      // Use the earliest answers in each matching group. Never select by score.
      const n = Math.min(left.length, right.length);
      before.counts.paired += n; after.counts.paired += n;
      before.counts.correct += left.slice(0,n).filter(row => row.score === 1).length;
      after.counts.correct += right.slice(0,n).filter(row => row.score === 1).length;
    }
    if (!before.counts.paired) comparison.reason = 'difficulty';
  }
  return comparison;
}
