import { Injectable } from '@nestjs/common';
import { guardTeachingOutput, type TeachingOutputAudience } from '../ai/teaching-output-guard';

/**
 * 232 §5 step two: the spoken reply of a running classroom turn, shown while the model is still writing it.
 * Process memory only — nothing here is stored, and the saved message still comes from the complete, checked output.
 * Every partial reply passes the same output guard as the final one. Until the reply is complete, the last
 * {@link DRAFT_HOLD_BACK} characters stay hidden, so a phrase the guard rejects is whole before any of it could show;
 * once any partial reply is rejected, nothing more of that turn is shown.
 */
export const DRAFT_HOLD_BACK = 40;
const MAXIMUM_DRAFT = 4000;
const escapes: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '"': '"', '\\': '\\', '/': '/' };

/** Decodes the `reply` string from a partial JSON object; null until its opening quote has arrived. */
export function partialReply(raw: string): { text: string; complete: boolean } | null {
  const match = /^\s*\{\s*"reply"\s*:\s*"/.exec(raw);
  if (!match) return null;
  let text = '';
  for (let index = match.index + match[0].length; index < raw.length; index++) {
    const char = raw[index];
    if (char === '"') return { text, complete: true };
    if (char !== '\\') { text += char; continue; }
    const next = raw[index + 1];
    if (next === undefined) break;
    if (next === 'u') {
      const hex = raw.slice(index + 2, index + 6);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) break;
      text += String.fromCharCode(parseInt(hex, 16)); index += 5; continue;
    }
    text += escapes[next] ?? ''; index++;
  }
  return { text, complete: false };
}

/** The part of a partial reply that may be shown now, or null when the guard rejects what has arrived. */
export function visibleDraft(raw: string, audience: TeachingOutputAudience): string | null {
  const reply = partialReply(raw);
  if (!reply) return '';
  if (!guardTeachingOutput({ reply: reply.text }, audience).allowed) return null;
  let complete = reply.complete;
  if (reply.complete) {
    // A reply can end in the first half of a contact request completed by the board.
    try {
      const output = JSON.parse(raw);
      if (output.reply !== reply.text || !guardTeachingOutput(output, audience).allowed) return null;
    } catch { complete = audience === 'adult'; }
  }
  let shown = reply.text;
  if (!complete) {
    // Padding must not push a guarded word outside the withheld tail.
    let held = 0, end = shown.length;
    for (const char of Array.from(shown).reverse()) {
      end -= char.length;
      if (/[\p{L}\p{N}。！？；，、]/u.test(char) && ++held === DRAFT_HOLD_BACK) break;
    }
    shown = shown.slice(0, end);
  }
  shown = shown.slice(0, MAXIMUM_DRAFT);
  const last = shown.charCodeAt(shown.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) shown = shown.slice(0, -1);
  return guardTeachingOutput(shown, audience).allowed ? shown : null;
}

@Injectable()
export class ClassroomTurnDrafts {
  private readonly drafts = new Map<string, { text: string; withheld: boolean; audience: TeachingOutputAudience }>();
  update(turnId: string, raw: string, audience: TeachingOutputAudience) {
    if (this.drafts.get(turnId)?.withheld) return;
    const text = visibleDraft(raw, audience);
    this.drafts.set(turnId, { text: text ?? '', withheld: text === null, audience });
  }
  get(turnId: string, audience?: TeachingOutputAudience) {
    const draft = this.drafts.get(turnId);
    if (!draft || draft.withheld || !draft.text || audience === 'minor' && draft.audience === 'adult') return;
    return draft.text;
  }
  clear(turnId: string) { this.drafts.delete(turnId); }
}
