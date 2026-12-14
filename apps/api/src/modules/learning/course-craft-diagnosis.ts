import { createHash } from 'node:crypto';
import type { LearningScope, MasteryEstimate, StudioSubject } from '@study-agent/contracts';
import type { InMemoryStoreService, InMemoryUserAccount } from '../../infrastructure/in-memory-store.service';
import type { DiagnosticsService } from '../diagnostics/diagnostics.service';
import type { SourceCourseRecord } from './source-course-content';

/**
 * What the blueprint may know about a learner's existing results (232 §6).
 * Names only, grouped by measured status; never scores, evidence ids or causes.
 * Atoms with no evidence are not listed: "unknown" is not "weak".
 */
export type CraftDiagnosisSummary = {
  subject: StudioSubject; measuredAt: string; atomCount: number;
  secure: string[]; fragile: string[]; learning: string[];
  notice: string;
  // Old checkpoints did not bind their summary to a scope. Never backfill it on read.
  scopeFingerprint?: string; insufficientCount?: number; omittedCount?: number;
};
const LIMIT = 40;

function scopeFingerprint(scope: LearningScope) {
  return createHash('sha256').update(JSON.stringify([scope.id, scope.version, scope.studentId, scope.subject, scope.grade,
    scope.term, [...scope.learnedAtomIds].sort()])).digest('hex');
}

export function summarizeDiagnosis(scope: LearningScope, estimates: MasteryEstimate[]): CraftDiagnosisSummary | null {
  const learned = new Set(scope.learnedAtomIds);
  const measured = estimates.filter(row => learned.has(row.atomId) && row.grade <= scope.grade && row.scoredCount > 0 &&
    !!row.lastMeasuredAt && Number.isFinite(Date.parse(row.lastMeasuredAt)) && ['secure', 'fragile', 'learning'].includes(row.status));
  const pick = (status: MasteryEstimate['status']) => measured.filter(row => row.status === status)
    .sort((a, b) => a.grade - b.grade || a.atomName.localeCompare(b.atomName)).slice(0, LIMIT);
  const secure = pick('secure'), fragile = pick('fragile'), learning = pick('learning');
  const used = [...secure, ...fragile, ...learning];
  if (!used.length) return null;
  const measuredAt = new Date(Math.max(...used.map(row => Date.parse(row.lastMeasuredAt!)))).toISOString();
  return { subject: scope.subject, measuredAt, atomCount: learned.size, scopeFingerprint: scopeFingerprint(scope),
    insufficientCount: learned.size - measured.length, omittedCount: measured.length - used.length,
    secure: secure.map(row => row.atomName), fragile: fragile.map(row => row.atomName), learning: learning.map(row => row.atomName),
    notice: '只参考当前档案、同一学科已确认范围内的正式测量。未列出的知识点不能当作薄弱。' };
}

/** Reads the learner's current estimates with the requester's own access; null when nothing measured. */
export function readCraftDiagnosis(diagnostics: DiagnosticsService, user: InMemoryUserAccount, studentId: string | null, subject: StudioSubject | null) {
  if (!studentId || !subject) return null;
  const profile = diagnostics.profile(user, studentId, subject);
  if (!profile.scope || profile.scope.studentId !== studentId || profile.scope.subject !== subject ||
      profile.studentId !== studentId || profile.subject !== subject) return null;
  return summarizeDiagnosis(profile.scope, profile.estimates);
}

/** Check the original snapshot without changing its generation fingerprint. */
export function craftDiagnosisCurrent(store: InMemoryStoreService, course: SourceCourseRecord) {
  const summary = course.craft?.diagnosis;
  if (!summary) return true;
  const { studentId, subject } = course;
  if (!studentId || !subject || summary.subject !== subject || !summary.scopeFingerprint) return false;
  const latest = store.select('learningScopes', { studentId, subject }).sort((a, b) => b.version - a.version)[0];
  return !!latest && scopeFingerprint(latest) === summary.scopeFingerprint;
}

/** The blueprint view's copy of the summary; nothing when the course was planned without measured results. */
export function learnerResults(summary: CraftDiagnosisSummary | null | undefined) {
  if (!summary) return {};
  const { measuredAt, secure, fragile, learning, notice, insufficientCount, omittedCount } = summary;
  return { learnerResults: { measuredAt, secure: [...secure], fragile: [...fragile], learning: [...learning], notice, insufficientCount, omittedCount } };
}
