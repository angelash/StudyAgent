import { describe, expect, it } from 'vitest';
import type { DiagnosticSession, DiagnosticStart, DiagnosticVerificationBlueprint, MeasurementItem } from '@study-agent/contracts';
import { selectBlueprintItems } from './assessment-blueprint';
import { questionExposureIdentity } from './question-exposure-identity';
import { paperExposed, questionExposure } from './question-exposure';
import { teachingAdoptionStore } from './textbook-teaching-adoption';

function face(id: string, reversed = false) {
  const stem = '下图线段的长度是多少？';
  const options = (reversed ? ['3 cm', '12 cm', '5 cm'] : ['5 cm', '12 cm', '3 cm'])
    .map((content, index) => ({ id: id + '-' + index, label: String.fromCharCode(65 + index), value: 'v' + index, content }));
  const document = { blocks: [{ id, type: 'group', children: [{ id: id + '-line', type: 'text', text: stem }] }],
    attachments: [{ id: id + '-attachment', url: '/line.svg', alt: '从0到5厘米的线段' }] };
  return { id, stem, answer: reversed ? 'v2' : 'v0', document, answerSchema: { mode: 'single_choice', questionId: id, options, responseShape: { value: 'string' } } };
}
const key = (input: Parameters<typeof questionExposureIdentity>[1]) => questionExposureIdentity('math', input);

describe('formal question exposure is separate from the packet review fingerprint', () => {
  it('matches regenerated block/choice IDs, permutation and remapped answers but preserves the visible solution', () => {
    const original = face('old'), shuffled = face('new', true);
    expect(key(original)).toMatch(/^[0-9a-f]{64}$/);
    expect(key(original)).toBe(key(shuffled));
    expect(key(original)).not.toBe(key({ ...shuffled, answer: 'v0' }));
    expect(key(original)).not.toBe(key({ ...original, stem: '线段长 5 cm²' }));
    expect(key({ ...original, stem: '5 cm²' })).not.toBe(key({ ...original, stem: '5 cm2' }));
    expect(key({ ...original, stem: '5 cm' })).not.toBe(key({ ...original, stem: '5 m' }));
    expect(key({ ...original, stem: '5 cm' })).not.toBe(key({ ...original, stem: '6 cm' }));
    expect(key(original)).not.toBe(key({ ...original, document: { ...original.document, attachments: [{ url: '/other.svg' }] } }));
    expect(key(original)).not.toBe(key({ ...original, answerSchema: { ...original.answerSchema, responseShape: { values: 'string[]' } } }));
    expect(key(original)).not.toBe(questionExposureIdentity('english', original));
  });

  it('treats multiple choice as a set but keeps sorting and geometric coordinates meaningful', () => {
    const base = face('old'), other = face('new', true);
    const multiple = (row: ReturnType<typeof face>, answer: string[]) => key({ ...row, answer, answerSchema: { ...row.answerSchema, mode: 'multiple_choice' } });
    expect(multiple(base, ['v0', 'v1'])).toBe(multiple(other, ['v1', 'v2']));
    const sort = (ids: string[], answer: string[]) => key({ ...base, answer,
      answerSchema: { mode: 'sorting', responseShape: { items: ids.map((id, index) => ({ id, label: String(index + 1) })) } } });
    expect(sort(['a', 'b'], ['a', 'b'])).toBe(sort(['r', 's'], ['r', 's']));
    expect(sort(['a', 'b'], ['a', 'b'])).not.toBe(sort(['r', 's'], ['s', 'r']));
    const hotspot = (x: number) => key({ ...base, answer: 'point',
      answerSchema: { mode: 'hotspot', responseShape: { imageUrl: '/plane.svg', targets: [{ id: 'point', x, y: 0.15, label: '位置' }] } } });
    expect(hotspot(0.2)).not.toBe(hotspot(0.3));
  });

  it('preserves the complete bilingual pairing while ignoring order on either side', () => {
    const match = (reversed: boolean, incorrect: boolean) => {
      const left = [{ id: 'g', label: 'green' }, { id: 'r', label: 'red' }, { id: 'y', label: 'yellow' }];
      const right = [{ id: 'a', label: '红色' }, { id: 'b', label: '黄色' }, { id: 'c', label: '绿色' }];
      const pairs = [{ left: 'g', right: incorrect ? 'a' : 'c' }, { left: 'r', right: incorrect ? 'c' : 'a' }, { left: 'y', right: 'b' }];
      if (reversed) { left.reverse(); right.push(right.shift()!); pairs.reverse(); }
      return questionExposureIdentity('english', { stem: '把颜色词卡和中文意义完整配对。', document: null, answer: { pairs },
        answerSchema: { mode: 'matching', responseShape: { left, right } } });
    };
    expect(match(false, false)).toBe(match(true, false));
    expect(match(false, false)).not.toBe(match(true, true));
  });

  it.each(['diagnostic', 'practice', 'legacy', 'paper'])('recovers %s exposure from the original student only', origin => {
    const previous = face('old'), current = face('current', true), studentId = 'learner';
    const faces = [previous, current];
    const state = {
      questions: faces.map(row => ({ id: row.id, subject: 'math', stem: row.stem, answer: row.answer })),
      questionDocuments: faces.map(row => ({ ...row.document, questionId: row.id })),
      questionAnswerSchemas: faces.map(row => row.answerSchema),
      practiceSessions: ['practice', 'legacy'].includes(origin) ? [{ studentId, subject: 'math', questionIds: ['old'], snapshots: origin === 'legacy' ? [] : [previous] }] : [],
      diagnosticSessions: origin === 'diagnostic' ? [{ studentId, subject: 'math', status: 'aborted', questionSnapshots: [previous] }] : [],
      paperSourceExposures: origin === 'paper' ? [{ studentId, input: { paperId: 'p' }, result: { document: true, sources: [] } }] : [],
      measurementCandidates: [{ questionId: 'old', paperId: 'p' }],
    };
    if (origin === 'practice' || origin === 'diagnostic') state.questions[0].stem = '题库改版后仍必须使用原曝光快照';
    const store = teachingAdoptionStore(state);
    expect(questionExposure(store, studentId, 'math', ['current']).seen.has('current')).toBe(true);
    expect(questionExposure(store, 'other', 'math', ['current']).seen.size).toBe(0);
    expect(paperExposed(store, studentId, 'math', current as unknown as DiagnosticSession['questionSnapshots'][number])).toBe(origin === 'paper');
  });

  it.each([false, true])('rejects repeated content across families and targets, verification=%s', verification => {
    const rows = ['first', 'second'].map((atomId, index) => ({ id: atomId, atomId, questionId: 'q' + index,
      family: 'f' + index, dimension: 'procedure', difficulty: 1, expectedSeconds: 30 } as MeasurementItem));
    const coverage = rows.map(({ atomId }) => ({ atomId, role: 'target' as const, selected: 0, required: 1 }));
    const spec = { groups: rows.map(({ atomId }) => ({ id: atomId, atomId, dimensions: ['procedure'], minIndependentFamilies: 1,
      selectedFamilies: [], itemIds: [] })) } as unknown as DiagnosticVerificationBlueprint;
    const command = { intent: verification ? 'verification' : 'baseline', subject: 'math' } as DiagnosticStart;
    const keys = new Map([['q0', key(face('q0'))!], ['q1', key(face('q1', true))!]]);
    const { selected, blueprint } = selectBlueprintItems(command, rows, coverage, 'seed', new Set(), 20, 5, verification ? spec : undefined, keys);
    expect(selected).toHaveLength(1);
    expect(coverage.map(point => point.selected).sort()).toEqual([0, 1]);
    if (verification) expect(blueprint.verification?.fullyCovered).toBe(false);
  });
});
