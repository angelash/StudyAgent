import { describe, expect, it } from 'vitest';
import { classroomBoardAnchor, classroomBoardPhrase, type ClassroomStep } from '@study-agent/contracts';
import { freezeSpeechTrack } from './classroom-presentation';

const step: ClassroomStep = {
  id: 'example', phase: 'example', title: '比较', durationMs: 10000,
  narration: '先别看下午记录。先固定总量。然后比较下午记录。最后复核固定总量。',
  blocks: [
    { id: 'title', kind: 'heading', text: '比较' },
    { id: 'points', kind: 'points', text: '方法', items: ['记下条件', '固定总量再比较'] },
    { id: 'table', kind: 'table', text: '统计表', atSentence: 1,
      table: { headers: ['时段', '人数'], rows: [['上午记录', '3'], ['下午记录', '5']] } }
  ]
};

describe('classroom board cues', () => {
  it('anchors only revealed content and can return to an earlier point via its literal phrase', () => {
    const { units } = freezeSpeechTrack(step.narration);
    const at = (index: number) => classroomBoardAnchor(step, index, units);
    expect(at(0)).toEqual({ blockId: 'points', itemIndex: 0 });
    expect(at(1)).toEqual({ blockId: 'points', itemIndex: 1 });
    expect(at(2)).toEqual({ blockId: 'table', itemIndex: 1 });
    expect(at(3)).toEqual({ blockId: 'points', itemIndex: 1 });
    expect(at(4)).toBeUndefined();
    expect(at(-1)).toBeUndefined();
    expect(classroomBoardAnchor({ ...step, blocks: step.blocks.slice(0, 1) }, 0, units)).toBeUndefined();
  });
  it('retains the final row for a one-unit legacy track and avoids partial words or invented matches', () => {
    const { units } = freezeSpeechTrack('下午记录。', 'legacy-v1');
    expect(classroomBoardAnchor(step, 0, units)).toEqual({ blockId: 'table', itemIndex: 1 });
    expect(classroomBoardPhrase('先固定总量', '固定总量，再检查。')).toBe('固定总量');
    expect(classroomBoardPhrase('conditions change', 'The conditions differ.')).toBe('conditions');
    expect(classroomBoardPhrase('rate', 'separate the facts')).toBe('');
    expect(classroomBoardPhrase('保持条件', '条件与结论')).toBe('');
  });
});
