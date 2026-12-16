import type { ClassroomScratchCommand, ClassroomScratchDraft } from '@study-agent/contracts';

export type ScratchDraft = ClassroomScratchDraft & {
  pending?: Pick<ClassroomScratchCommand, 'requestKey' | 'previousCount' | 'review'>;
};

export function blankScratch(): ScratchDraft {
  return { strokes: [], recognitionText: '', correctedText: '' };
}

export function readScratch(key: string): { draft: ScratchDraft; notice?: string } {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return { draft: blankScratch() };
    const { strokes, recognitionText, correctedText, pending } = JSON.parse(raw) as ScratchDraft;
    if (typeof recognitionText !== 'string' || recognitionText.length > 1200 ||
        typeof correctedText !== 'string' || correctedText.length > 1200 ||
        !Array.isArray(strokes) || strokes.length > 64) throw Error();
    let count = 0;
    const clean = strokes.map(({ points }) => {
      if (!Array.isArray(points) || !points.length) throw Error();
      count += points.length;
      if (count > 1024) throw Error();
      return { points: points.map(({ x, y }) => {
        if (![x,y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) throw Error();
        return { x, y };
      }) };
    });
    const draft: ScratchDraft = { strokes: clean, recognitionText, correctedText };
    if (pending !== undefined) {
      const { requestKey, previousCount, review } = pending;
      if (typeof requestKey !== 'string' || !/^[a-zA-Z0-9_-]{8,180}$/.test(requestKey) ||
        !Number.isInteger(previousCount) || previousCount < 0 || previousCount >= 12 ||
        typeof review !== 'boolean' || !correctedText.trim()) throw Error();
      draft.pending = { requestKey, previousCount, review };
    }
    return { draft };
  } catch {
    return { draft: blankScratch(), notice: '无法恢复本机草稿，请先核对已保存的版本。' };
  }
}
