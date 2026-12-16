'use client';

import * as React from 'react';
import type { ClassroomChatMessage, ClassroomQuickItem, ClassroomSessionView } from '@study-agent/contracts';
import { apiRequest, ApiRequestError } from '../../../lib/api';
import { taskErrorText } from '../../../lib/model-task-feedback';
import { teachingProject } from '../../../lib/teaching-project';
import './quick-check.css';

type FeedbackProps = {
  message: ClassroomChatMessage;
  session: ClassroomSessionView;
  busy: boolean;
  canReply: boolean;
  onReply: () => void;
  onLocate: () => void;
  pause: () => void;
  onBusy: (value: boolean) => void;
  onSession: (value: ClassroomSessionView) => void;
  beforeAnswer: () => Promise<unknown>;
};
type Choice = { selectedIndex: number; requestKey?: string };

function choiceKey({ session, message }: FeedbackProps, id: string) {
  return 'study.classroom.quick.v1.' + JSON.stringify([session.ownerUserId, session.id, session.contentFingerprint, message.id, id]);
}

function readChoice(key: string, count: number): Choice | null {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    if (Number.isInteger(saved?.selectedIndex) && saved.selectedIndex >= 0 && saved.selectedIndex < count &&
      (saved.requestKey === undefined || typeof saved.requestKey === 'string' && /^[a-zA-Z0-9_-]{8,180}$/.test(saved.requestKey))) {
      return { selectedIndex: saved.selectedIndex, requestKey: saved.requestKey };
    }
  } catch { /* Never submit a malformed choice. */ }
  return null;
}

function Check({ question, feedback, transfer = false }: {
  question: ClassroomQuickItem;
  feedback: FeedbackProps;
  transfer?: boolean;
}) {
  const { session, message, busy, onBusy, pause, beforeAnswer, onSession } = feedback;
  const { id, prompt, options, answer } = question;
  const key = choiceKey(feedback, id);
  const [choice, setChoice] = React.useState(() => answer ? null : readChoice(key, options.length));
  const [error, setError] = React.useState(''), [volatile, setVolatile] = React.useState(false);
  const sending = React.useRef(false);
  function write(value: Choice | null) {
    setChoice(value);
    try {
      if (value) localStorage.setItem(key, JSON.stringify(value)); else localStorage.removeItem(key);
      setVolatile(false);
    } catch { setVolatile(true); }
  }
  React.useEffect(() => {
    if (answer) { try { localStorage.removeItem(key); } catch { /* The saved answer takes priority. */ } }
  }, [key, answer]);
  async function submit() {
    if (busy || sending.current || !choice || answer) return;
    sending.current = true;
    onBusy(true); pause(); setError('');
    const path = '/learning/classroom/sessions/' + encodeURIComponent(session.id);
    const headers = { 'X-Study-Actor': session.ownerUserId };
    function receipt(value: ClassroomSessionView) {
      if (value.id !== session.id || value.ownerUserId !== session.ownerUserId || value.studentId !== session.studentId ||
        value.contentFingerprint !== session.contentFingerprint) throw Error('课堂内容已变化，请重新打开原课堂。');
      const check = value.messages.find(item => item.id === message.id)?.quickCheck;
      const current = transfer ? check?.answer?.transfer : check;
      if (!current || current.id !== id) throw Error('这道题已变化，请重新打开原课堂。');
      if (!current.answer) return false;
      onSession(value); write(null);
      return true;
    }
    try {
      await beforeAnswer();
      if (choice.requestKey && receipt(await apiRequest<ClassroomSessionView>(path, { headers, cache: 'no-store' }))) return;
      const original = { selectedIndex: choice.selectedIndex, requestKey: choice.requestKey ?? crypto.randomUUID() };
      write(original);
      const result = await apiRequest<ClassroomSessionView>(path + '/quick-checks', {
        method: 'POST', headers, body: JSON.stringify({ messageId: message.id, questionId: id, ...original })
      });
      if (!receipt(result)) throw Error('暂未读到本题结果，请找回原提交。');
    } catch (reason) {
      if (reason instanceof ApiRequestError && [400, 401, 403, 404, 422].includes(reason.status)) write({ selectedIndex: choice.selectedIndex });
      setError(taskErrorText(reason));
    } finally { sending.current = false; onBusy(false); }
  }
  const selected = answer?.selectedIndex ?? choice?.selectedIndex;
  const name = transfer ? '换个情境再试' : '随答小测';
  return <section className="cl-quick" aria-label={name}>
    <small>{name} · 不计入正式测评</small>
    <fieldset disabled={busy || Boolean(answer || choice?.requestKey)}>
      <legend>{prompt}</legend>
      {options.map((option, index) => <label key={index} data-correct={answer && index === answer.correctIndex}>
        <input type="radio" name={key} checked={selected === index}
          onChange={() => { pause(); write({ selectedIndex: index }); setError(''); }}/>
        <span>{option}{answer && index === answer.correctIndex && ' ✓ 正确项'}</span>
      </label>)}
    </fieldset>
    {answer ? <div role="status">
      <strong>{answer.correct ? '答对了' : '再看这一步'}</strong>
      {answer.optionFeedback && answer.optionFeedback !== answer.explanation && <p>{answer.optionFeedback}</p>}
      <p>{answer.explanation}</p>
    </div> : <>
      {choice && !choice.requestKey && <small>{volatile ? '本机无法保存，刷新将丢失当前选择。' : '本机已保存选择，尚未提交。'}</small>}
      {error && <p role="alert">{error}</p>}
      <button type="button" disabled={busy || !choice} onClick={() => void submit()}>
        {choice?.requestKey ? '找回原提交' : transfer ? '提交迁移题' : '提交小测'}
      </button>
    </>}
  </section>;
}

export function TurnFollowup(props: FeedbackProps) {
  const { message, canReply, onReply, onLocate, busy } = props;
  const check = message.quickCheck, anchor = message.anchor;
  const [expanded, setExpanded] = React.useState(() => Boolean(check &&
    (check.answer || readChoice(choiceKey(props, check.id), check.options.length))));
  if (message.role !== 'assistant' || message.modelId === teachingProject) return null;
  return <div className="cl-followup">
    {anchor && <button type="button" className="cl-follow-anchor" disabled={busy} onClick={onLocate}>
      回到提问处 · 第 {anchor.page + 1} 页 · {anchor.stepTitle}
      <span>{anchor.sentenceText}</span>
    </button>}
    {check && <details className="cl-quick-group" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>{check.answer ? '回看随答小测' : '做一道随答小测'}</summary>
      <Check key={check.id} question={check} feedback={props}/>
      {check.answer?.transfer && <Check key={check.answer.transfer.id} question={check.answer.transfer} feedback={props} transfer/>}
    </details>}
    {canReply && <button type="button" disabled={busy} onClick={onReply}>继续追问</button>}
  </div>;
}
