'use client';

import * as React from 'react';
import {
  classroomStepUnits, classroomTurnIntents, type ClassroomPlaybackAnchor,
  type ClassroomSessionView, type ClassroomTurnIntent, type ClassroomTurnReference
} from '@study-agent/contracts';

export type TurnContext = ClassroomTurnReference & { questionId?: string };
type Playback = { unitId: string; version?: string; value: ClassroomPlaybackAnchor };
type Draft = { text: string; intent: ClassroomTurnIntent; context: TurnContext; playback?: Playback; requestKey?: string };

function readPlayback(saved?: Playback): Playback | undefined {
  const value = saved?.value;
  if (!saved || !value || typeof saved.unitId !== 'string' || typeof saved.version !== 'string') return;
  const elapsed = value.elapsedMs;
  if (elapsed !== undefined && (!Number.isInteger(elapsed) || elapsed < 0 || elapsed > 3600000)) return;
  const unit = { unitId: saved.unitId, version: saved.version };
  if (value.kind === 'audio' && elapsed != null && Number.isInteger(value.durationMs) &&
    value.durationMs > 0 && value.durationMs <= 3600000 && elapsed <= value.durationMs) {
    return { ...unit, value: { kind: 'audio', durationMs: value.durationMs, elapsedMs: elapsed } };
  }
  if (value.kind === 'boundary' && Number.isInteger(value.charIndex) && value.charIndex >= 0) {
    return { ...unit, value: { kind: 'boundary', charIndex: value.charIndex, elapsedMs: elapsed } };
  }
}

function readDraft(session: ClassroomSessionView, key: string): Draft | null {
  try {
    const data = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (!data || typeof data.text !== 'string' || data.text.length > 2000 || !classroomTurnIntents.some(item => item.id === data.intent)) return null;
    const { questionId, practiceFocus, replyToMessageId, scratchVersionId } = data.context;
    const context: TurnContext = {};
    if (replyToMessageId && session.messages.some(item => item.id === replyToMessageId && item.role === 'assistant')) context.replyToMessageId = replyToMessageId;
    else if (typeof scratchVersionId==='string' && scratchVersionId.length>0 && scratchVersionId.length<=200 &&
      session.answers.some(answer=>answer.questionId===questionId && !answer.skipped && (!answer.disposition||answer.disposition==='answered'))) {
      context.questionId=questionId;context.scratchVersionId=scratchVersionId;
      if(practiceFocus==='reason')context.practiceFocus='reason';
    }
    else if (['reason','transfer'].includes(practiceFocus) && session.answers.some(answer => answer.questionId === questionId && !answer.skipped)) {
      context.questionId = questionId; context.practiceFocus = practiceFocus;
    }
    return { text: data.text, intent: data.intent, context, playback: readPlayback(data.playback),
      requestKey: typeof data.requestKey === 'string' ? data.requestKey : undefined };
  } catch { return null; }
}

export function useTurnDraft(session: ClassroomSessionView, initialText: string) {
  const key = 'study.classroom.question.v1.' + JSON.stringify([session.ownerUserId, session.id, session.contentFingerprint]);
  const [saved] = React.useState(() => readDraft(session, key));
  const [question, setQuestion] = React.useState(saved?.text ?? initialText);
  const [intent, setIntent] = React.useState<ClassroomTurnIntent>(saved?.intent ?? 'question');
  const [context, setContext] = React.useState<TurnContext>(saved?.context ?? {});
  const [requestKey, submitted] = React.useState(saved?.requestKey);
  const [volatile, setVolatile] = React.useState(false);
  const position = React.useRef(saved?.playback);
  function playback(latest: ClassroomSessionView, value?: ClassroomPlaybackAnchor) {
    const unit = classroomStepUnits(latest, latest.lesson.steps[latest.cursor])[latest.sentenceCursor ?? 0];
    const unitId = unit?.id;
    const version = latest.presentation?.version;
    if (value && unitId) position.current = { value, unitId, version };
    const anchor = position.current;
    if (!unit || !anchor || anchor.unitId !== unitId || anchor.version !== version) return;
    if (anchor.value.kind === 'boundary' && anchor.value.charIndex >= unit.text.length) return;
    return anchor.value;
  }
  React.useEffect(() => {
    try {
      if (!question.trim() && !context.replyToMessageId && !context.questionId) {
        sessionStorage.removeItem(key);
      } else {
        sessionStorage.setItem(key, JSON.stringify({ text: question, context, intent, playback: position.current, requestKey }));
      }
      setVolatile(false);
    } catch { setVolatile(true); }
  }, [key, question, context, intent, requestKey]);
  return { question, setQuestion, intent, setIntent, context, setContext, requestKey, submitted, playback, volatile };
}
