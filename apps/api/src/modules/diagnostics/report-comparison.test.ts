import { describe, expect, it } from 'vitest';
import type { DiagnosticReport, DiagnosticResponse, DiagnosticSession } from '@study-agent/contracts';
import { compareReportAttempts } from './report-comparison';

function attempt(id: string, count: number) {
  const evidence = Array.from({ length: count }, (_, index) => ({
    studentId: 'learner', sessionId: id, id: id + index, itemId: id + index, questionId: id + index,
    atomId: 'target', atomVersion: 3, atomDefinitionFingerprint: 'definition', submittedAt: '2026-12-08T00:0' + index + ':00Z',
    gradingVersion: 'rules', mappingVersion: 1, questionVersion: 1, disposition: 'answered', status: 'scored',
    hintLevel: 0, priorExposure: false, dimension: 'procedure', score: index === 0 ? 0 : 1
  })) as DiagnosticResponse[];
  const common = { studentId: 'learner', subject: 'math', status: 'completed' };
  const session = { ...common, id,
    reportOrigin: id === 'after' ? { sessionId: 'before', version: 2, targetAtomId: 'target', targetDefinitionFingerprint: 'definition' } : undefined,
    itemSnapshots: evidence.map(row => ({ ...row, version: 1, difficulty: 2 })),
    questionSnapshots: evidence.map(row => ({ id: row.questionId, answerSchema: { mode: 'numeric_blank' } }))
  } as unknown as DiagnosticSession;
  const report = { ...common, sessionId: id, evidence, estimates: [{ mastery: id === 'before' ? 0.05 : 1 }],
    scopeSnapshot: { id: 'scope', version: 4 }, measurementVersion: 'v1', familyIdentityVersion: 'v1',
    coverage: [{ atomId: 'target', role: 'target', selected: count }], definitionContext: { origin: 'started',
      atoms: [{ id: 'target', version: 3, fingerprint: 'definition', name: '除法' }], incompatibleEvidenceIds: [], unverifiedEvidenceIds: [] }
  } as unknown as DiagnosticReport;
  return { session, report, version: id === 'before' ? 2 : 1 };
}

describe('follow-up report comparison', () => {
  it('pairs earliest equal-difficulty independent responses, never the highest scores or cumulative estimates', () => {
    const left = attempt('before', 4), right = attempt('after', 2);
    right.report.evidence[0].score = 1;
    const result = compareReportAttempts(left,right);
    expect(result).toMatchObject({ reason: 'matched', source: { total: 4, paired: 2, correct: 1 }, current: { total: 2, paired: 2, correct: 2 } });
    expect(JSON.stringify(result)).not.toMatch(/mastery|rawScore|delta/);
    left.report.estimates[0].mastery = 1;
    expect(compareReportAttempts(left,right)).toEqual(result);
  });
  it('lists help, skips, self-report and exposure separately without counting them as independent', () => {
    const left = attempt('before', 5), right = attempt('after', 5);
    right.report.evidence[0].hintLevel = 1;
    right.report.evidence[1].disposition = 'skip';
    right.report.evidence[2].disposition = 'dont_know';
    right.report.evidence[3].priorExposure = true;
    right.report.evidence[4].questionId = left.report.evidence[0].questionId;
    expect(compareReportAttempts(left,right)).toMatchObject({ reason:'independence',
      current: { total: 5, helped: 1, skipped: 1, unsure: 1, exposed: 2, paired: 0, independent: 0 } });
  });
  it('keeps a source version bound and distinguishes scope, definition, target, difficulty and rule changes', () => {
    const left = attempt('before', 1), right = attempt('after', 1);
    right.session.itemSnapshots[0].difficulty = 4;
    expect(compareReportAttempts(left,right)?.reason).toBe('difficulty');
    right.report.measurementVersion = 'v2';
    expect(compareReportAttempts(left,right)?.reason).toBe('version');
    right.report.scopeSnapshot!.version++;
    expect(compareReportAttempts(left,right)?.reason).toBe('scope');
    right.report.definitionContext!.atoms[0].version++;
    expect(compareReportAttempts(left,right)?.reason).toBe('definition');
    left.report.coverage[0].role = 'prerequisite';
    expect(compareReportAttempts(left,right)?.reason).toBe('target');
    left.version++;
    expect(compareReportAttempts(left,right)).toBeUndefined();
  });
});
