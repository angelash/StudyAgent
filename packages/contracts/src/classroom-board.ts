import type { ClassroomDiagram, ClassroomStep } from './classroom';
import type { ClassroomSpeechTrack, ClassroomSpeechUnit } from './classroom-speech';

export type ClassroomBoardAnchor = { blockId: string; itemIndex?: number };

/** Only highlight a literal phrase shared by the spoken unit and the visible note.
 * No inferred word timings, partial English words or arbitrary markup. */
export function classroomBoardPhrase(note: string, spoken: string) {
  let best = '';
  for (const [token] of note.slice(0, 512).matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|[\p{Script=Latin}]+/gu)) {
    if (/^\p{Script=Latin}/u.test(token)) {
      if (token.length >= 4 && token.length <= 24 && token.length > best.length &&
        spoken.match(/[\p{Script=Latin}]+/gu)?.includes(token)) best = token;
      continue;
    }
    const letters = Array.from(token);
    for (let size = Math.min(16, letters.length); size >= 3 && size > best.length; size--) {
      for (let start = 0; start + size <= letters.length; start++) {
        const phrase = letters.slice(start, start + size).join('');
        if (spoken.includes(phrase)) { best = phrase; break; }
      }
    }
  }
  return best;
}

/** Use the same visibility limit as BoardStep. Never anchor a turn to a future note. */
export function classroomBoardAnchor(step: ClassroomStep, sentence: number, units: readonly ClassroomSpeechUnit[]) {
  const unit = units[sentence];
  if (!unit || !Number.isInteger(sentence)) return;
  let best: ClassroomBoardAnchor | undefined, bestMatch = -1, latest = -1, priority = -1;
  for (const block of step.blocks) {
    if (block.kind === 'heading') continue;
    const rank = block.kind === 'points' || block.kind === 'table' ? 2 : block.kind === 'text' ? 1 : 0;
    const consider = (text: string, index?: number) => {
      const at = Math.min((block.atSentence ?? 0) + (index ?? 0), units.length - 1);
      if (at > sentence) return;
      const match = classroomBoardPhrase(text, unit.text).length;
      if (match < bestMatch || (match === bestMatch && (at < latest || at === latest && rank <= priority))) return;
      best = { blockId: block.id, ...(index !== undefined ? { itemIndex: index } : {}) };
      bestMatch = match;
      latest = at;
      priority = rank;
    };
    if (block.kind === 'points') block.items?.forEach(consider);
    else if (block.kind === 'table') block.table?.rows.forEach((cells, index) => consider(cells.join(' '), index));
    else consider(block.text);
  }
  return best;
}

export type ClassroomBoardTable = { title: string; headers: string[]; rows: string[][] };
export type ClassroomBoardFormula = { label: string; latex: string; meaning: string };
export type ClassroomBoardReveal = { version: 'speech-v2'; sourceSha256: string; pointUnitIds: string[];
  tableRowUnitIds: string[]; formulaUnitIds: string[] };
export type ClassroomReplyBoard = { title: string; points: string[]; diagram?: ClassroomDiagram | null;
  table?: ClassroomBoardTable; formulas?: ClassroomBoardFormula[]; reveal?: ClassroomBoardReveal };
export type ClassroomBoardProgress = { mode: 'legacy'|'verified'|'invalid'; points: number; tableRows: number; formulas: number };

/** Reveal only whole items tied to actual frozen units. Legacy notes retain their complete view. */
export function classroomBoardProgress(board: ClassroomReplyBoard, speech?: ClassroomSpeechTrack, throughUnitId?: string | null): ClassroomBoardProgress {
  const full = { points: board.points.length, tableRows: board.table?.rows.length ?? 0, formulas: board.formulas?.length ?? 0 };
  if (!board.reveal) return { mode: 'legacy', ...full };
  const plan = board.reveal, units = speech?.units ?? [], indices = new Map(units.map((unit, index) => [unit.id, index]));
  const groups = [[plan.pointUnitIds, full.points], [plan.tableRowUnitIds, full.tableRows], [plan.formulaUnitIds, full.formulas]] as const;
  const valid = speech?.version === plan.version && speech.sourceSha256 === plan.sourceSha256 && groups.every(([ids, count]) =>
    Array.isArray(ids) && ids.length === count && ids.every((id, index) => indices.has(id) && (index === 0 || indices.get(ids[index - 1])! <= indices.get(id)!)));
  const position = throughUnitId === undefined ? units.length : throughUnitId === null ? -1 : indices.get(throughUnitId);
  if (!valid || position === undefined) return { mode: 'invalid', ...full };
  const count = (ids: string[]) => ids.filter(id => indices.get(id)! <= position).length;
  return { mode: 'verified', points: count(plan.pointUnitIds), tableRows: count(plan.tableRowUnitIds), formulas: count(plan.formulaUnitIds) };
}
