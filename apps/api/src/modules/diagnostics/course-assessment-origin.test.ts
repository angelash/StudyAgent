import { describe, expect, it } from 'vitest';
import { diagnosticStartSchema, type DiagnosticSession, type LearningScope } from '@study-agent/contracts';
import type { InMemoryStoreService } from '../../infrastructure/in-memory-store.service';
import { compileSelector, type DomainSelector } from '../../infrastructure/domain-selection';
import { prepareCourseOrigin } from './course-assessment-origin';

function fixture() {
  const context = { studentId: 'child', subject: 'math' as const };
  const scope = { ...context, id: 'scope', grade: 5, version: 1, term: 'upper', textbookVersion: 'test', learnedAtomIds: ['a', 'b'] } as LearningScope;
  const unit = { id: 'first', lessons: [{ kind: 'learn', atomId: 'a', targetAtomIds: ['a', 'b'] }, { kind: 'exam', atomId: 'ignored' }] };
  const course = { ...context, id: 'course', fingerprint: 'digest', source: 'studyagent_curriculum', grade: 5, term: 'upper', textbookVersion: 'test',
    scopeVersion: 1, status: 'active', units: [unit, { ...unit, id: 'second' }], focusAtomIds: scope.learnedAtomIds };
  const atoms = ['a', 'b'].map(id => ({ id, grade: 5, status: 'published', version: 1, subject: 'math', objective: 'objective', prerequisiteIds: [] }));
  const sessions: DiagnosticSession[] = [];
  const rows: Record<string, unknown[]> = { studioCourses: [course], knowledgeAtoms: atoms, diagnosticSessions: sessions };
  const select = (key: string, where: DomainSelector) => rows[key].filter(compileSelector(where));
  const store = { select, find: (key: string, where: DomainSelector) => select(key, where)[0] } as unknown as InMemoryStoreService;
  const reference = { courseId: course.id, courseFingerprint: course.fingerprint, courseRevision: 0, unitId: unit.id };
  const command = diagnosticStartSchema.parse({ ...context, intent: 'baseline', courseOrigin: reference, targetAtomIds: ['a', 'b'] });
  const origin = prepareCourseOrigin(store, command, scope)!;
  const baseline = { ...context, status: 'completed', intent: 'baseline', scopeSnapshot: structuredClone(scope), courseOrigin: origin,
    coverage: ['a', 'b'].map(atomId => ({ atomId, role: 'target', selected: 1 })), itemIds: ['i1', 'i2'],
    itemSnapshots: [{ id: 'i1', atomId: 'a' }, { id: 'i2', atomId: 'b' }] } as DiagnosticSession;
  const verify = () => prepareCourseOrigin(store, { ...command, intent: 'verification' }, scope);
  return { command, store, scope, atoms, sessions, baseline, verify };
}

describe('textbook unit assessment origins', () => {
  it('resolves all learn targets on the server, retaining legacy revision zero, and requires a completed baseline', () => {
    const { verify, baseline, sessions } = fixture();
    expect(verify).toThrow(/课前摸底/);
    sessions.push(baseline);
    expect(verify()).toMatchObject({ courseRevision: 0, targetVersions: [{ atomId: 'a', version: 1 }, { atomId: 'b', version: 1 }] });
  });
  it('rejects cross-profile references, stale revisions, changed scopes and edited target lists', () => {
    const { store, scope, command } = fixture();
    for (const change of [{ studentId: 'other' }, { subject: 'english' }, { targetAtomIds: ['a'] }, { includePrerequisites: true },
      { courseOrigin: { ...command.courseOrigin, courseRevision: 1 } }, { courseOrigin: { ...command.courseOrigin, courseFingerprint: 'old' } }])
      expect(() => prepareCourseOrigin(store, diagnosticStartSchema.parse({ ...command, ...change }), scope)).toThrow();
    expect(() => prepareCourseOrigin(store, command, { ...scope, version: 2 })).toThrow(/范围/);
  });
  it.each(['legacy', 'aborted', 'paused', 'prerequisite', 'zero', 'missingItem', 'otherUnit', 'version', 'definition', 'scope'])('keeps locked for %s', kind => {
    const { verify, sessions, baseline, atoms } = fixture();
    sessions.push(baseline);
    if (kind === 'legacy') delete baseline.courseOrigin;
    if (kind === 'aborted' || kind === 'paused') baseline.status = kind;
    if (kind === 'prerequisite') baseline.coverage[1].role = 'prerequisite';
    if (kind === 'zero') baseline.coverage[1].selected = 0;
    if (kind === 'missingItem') baseline.itemIds.pop();
    if (kind === 'otherUnit') baseline.courseOrigin!.unitId = 'second';
    if (kind === 'version') atoms[0].version++;
    if (kind === 'definition') atoms[0].objective = 'changed';
    if (kind === 'scope') baseline.scopeSnapshot.id = 'old';
    expect(verify).toThrow(/课前摸底/);
  });
});
