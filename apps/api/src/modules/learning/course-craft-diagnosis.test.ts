import { describe, expect, it } from 'vitest';
import type { LearningScope, MasteryEstimate } from '@study-agent/contracts';
import { craftDiagnosisCurrent, readCraftDiagnosis, summarizeDiagnosis } from './course-craft-diagnosis';

const estimate = (atomName: string, status: MasteryEstimate['status'], grade = 4): MasteryEstimate => ({
  atomId: 'atom:' + atomName, atomName, grade, mastery: status === 'unknown' ? null : 0.5, lower: null, upper: null, status,
  rawCorrect: 0, scoredCount: 2, effectiveSamples: 0, independentFamilies: 0, dimensions: [], independentRate: null,
  transferVerified: false, retentionVerified: false, evidenceIds: ['evidence-' + atomName], lastMeasuredAt: '2026-11-24T00:00:00Z', algorithmVersion: 'test',
});

const scope = (names: string[]): LearningScope => ({
  id: 'math-scope', version: 1, studentId: 'learner', subject: 'math', grade: 6, term: 'upper', learnedAtomIds: names.map(name => 'atom:' + name),
  textbookVolumeId: null, textbookVersion: '测试', currentAtomId: null, minutesPerSession: 15, progressMode: 'knowledge', selectedLessonIds: [], confirmedAt: '2026-11-23',
});

describe('course craft diagnosis summary', () => {
  it('returns nothing when no atom has measured evidence, so unknown never reads as weak', () => {
    expect(summarizeDiagnosis(scope(['分数加法','通分']), [estimate('分数加法', 'unknown'), estimate('通分', 'insufficient')])).toBeNull();
    expect(summarizeDiagnosis(scope(['分数加法']), [])).toBeNull();
  });
  it('groups names by measured status, ordered by grade, without scores, ids or unmeasured atoms', () => {
    const summary = summarizeDiagnosis(scope(['乘法','分数加法','通分','加法','比例']), [estimate('乘法', 'secure', 3), estimate('分数加法', 'fragile', 5), estimate('通分', 'learning', 5),
      estimate('加法', 'secure', 2), estimate('比例', 'unknown', 6)])!;
    expect(summary).toMatchObject({ subject: 'math', atomCount: 5, secure: ['加法', '乘法'], fragile: ['分数加法'], learning: ['通分'], measuredAt: '2026-11-24T00:00:00.000Z' });
    expect(JSON.stringify(summary)).not.toMatch(/比例|evidence-|atom:|0\.5/);
    expect(summary.notice).toContain('不能当作薄弱');
  });
  it('caps each list so a large curriculum cannot crowd out the model context', () => {
    const many = Array.from({ length: 90 }, (_, index) => estimate('点' + String(index).padStart(2, '0'), 'secure'));
    const summary = summarizeDiagnosis(scope(many.map(row => row.atomName)), many)!;
    expect(summary.secure).toHaveLength(40);
    expect(summary.omittedCount).toBe(50);
  });
  it('uses only dated measurement evidence in the requested learner and subject scope', () => {
    const current = scope(['通分', '除法', '乘法', '比例']);
    const estimates = [estimate('通分','learning'), { ...estimate('乘法','secure'), lastMeasuredAt: null },
      { ...estimate('除法','fragile'), scoredCount: 0 }, { ...estimate('越界','secure'), lastMeasuredAt: '2026-12-01' }];
    const profile = { studentId: current.studentId, subject: current.subject, scope: current, estimates };
    const read = (value: unknown, studentId: string | null = current.studentId) =>
      readCraftDiagnosis({ profile: () => value } as any, {} as any, studentId, 'math');
    expect(read(profile)).toMatchObject({ secure: [], fragile: [], learning: ['通分'], insufficientCount: 3, measuredAt: '2026-11-24T00:00:00.000Z' });
    for (const mismatch of [null, { ...current, studentId: 'other' }, { ...current, subject: 'english' }])
      expect(read({ ...profile, scope: mismatch })).toBeNull();
    expect(read(profile, null)).toBeNull();
    expect(() => readCraftDiagnosis({ profile: () => { throw Error('revoked'); } } as any, {} as any, 'learner', 'math')).toThrow('revoked');
  });
  it('never backfills a scope on a historical generation or carries it to another learner', () => {
    const current = scope(['通分']);
    const saved = summarizeDiagnosis(current, [estimate('通分','learning')])!;
    const old = { ...saved }; delete old.scopeFingerprint;
    const course = { studentId: current.studentId, subject: current.subject, craft: { diagnosis: old } };
    const bytes = JSON.stringify(course);
    const store = { select: () => [current] };
    expect(craftDiagnosisCurrent(store as any, course as any)).toBe(false);
    expect(JSON.stringify(course)).toEqual(bytes);
    course.craft.diagnosis = saved;
    expect(craftDiagnosisCurrent(store as any, course as any)).toBe(true);
    expect(craftDiagnosisCurrent({ select: () => [{ ...current, studentId: 'other' }] } as any, course as any)).toBe(false);
    expect(craftDiagnosisCurrent({ select: () => [{ ...current, learnedAtomIds: [] }] } as any, course as any)).toBe(false);
  });
});
