'use client';

import * as React from 'react';
import type { AssistantHistoryMessage, AssistantQuickQuestion } from '@study-agent/contracts';
import { ApiRequestError } from '../lib/api';
import { taskErrorText, taskRequest } from '../lib/model-task-feedback';

type Props = {
  message: AssistantHistoryMessage;
  ownerId: string;
  disabled: boolean;
  readOnly: boolean;
  onUpdate: (value: AssistantHistoryMessage) => void;
};
type Action = 'hint' | 'answer';
type Draft = { selected?: number; pending?: { action: Action; requestKey: string } };

function readDraft(key: string, item: AssistantQuickQuestion): Draft {
  if (item.answer) return {};
  try {
    const { selected, pending } = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (selected != null && (!Number.isInteger(selected) || selected < 0 || selected >= item.options.length)) return {};
    if (pending && (pending.action === 'hint' && item.hint || pending.action === 'answer' && selected == null ||
      !['hint','answer'].includes(pending.action) || !/^[a-zA-Z0-9_-]{8,180}$/.test(pending.requestKey))) return { selected };
    return { selected, pending };
  } catch { return {}; }
}

export function AssistantQuickQuestions(props: Props) {
  const [sending, setSending] = React.useState(false);
  return <section className="assistant-quick" aria-label="随答练习">
    <h4>练两题</h4>
    <p>每题保留首次作答。查看提示后会标记为辅助作答，两题都不计入正式能力测量。</p>
    {props.message.quickQuestions?.map((item, index) => <Question key={item.id} {...props}
      item={item} index={index} disabled={sending || props.disabled} setSending={setSending}/>)}
  </section>;
}

function Question({ ownerId, message, item, index, disabled, readOnly, onUpdate, setSending }: Props & {
  item: AssistantQuickQuestion; index: number; setSending: (value: boolean) => void;
}) {
  const key = 'study.assistant.quick.v1.' + JSON.stringify([ownerId, message.sessionId, message.id, item.id]);
  const [draft, setDraft] = React.useState(() => readDraft(key, item));
  const [notice, setNotice] = React.useState(''), [volatile, setVolatile] = React.useState(false);
  const active = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => { active.current?.abort(); }, []);
  React.useEffect(() => {
    if (item.answer) {
      try { localStorage.removeItem(key); } catch { /* The immutable receipt wins. */ }
    } else if (item.hint && draft.pending?.action === 'hint') store({ selected: draft.selected });
  }, [item.answer, item.hint, key]);
  function store(value: Draft) {
    setDraft(value);
    try {
      if (value.pending || value.selected != null) localStorage.setItem(key, JSON.stringify(value));
      else localStorage.removeItem(key);
      setVolatile(false);
    } catch { setVolatile(true); }
  }
  async function send(action: Action) {
    if (readOnly || disabled || item.answer || active.current || (action === 'answer' && draft.selected == null)) return;
    const controller = new AbortController();
    const pending = draft.pending ?? { action, requestKey: crypto.randomUUID() };
    active.current = controller;
    setSending(true); setNotice(''); store({ ...draft, pending });
    try {
      const path = '/ai/assistant/sessions/' + encodeURIComponent(message.sessionId) + '/quick-questions';
      const result = await taskRequest<AssistantHistoryMessage>(path, {
        method: 'POST', signal: controller.signal, headers: { 'X-Study-Actor': ownerId },
        body: JSON.stringify({ messageId: message.id, questionId: item.id, action: pending.action,
          requestKey: pending.requestKey, ...(pending.action === 'answer' ? { selectedIndex: draft.selected } : {}) })
      });
      if (controller.signal.aborted) return;
      const updated = result.quickQuestions?.find(q => q.id === item.id);
      if (result.id !== message.id || result.sessionId !== message.sessionId || result.sender !== 'assistant' ||
        result.reviewStatus && result.reviewStatus !== 'restored' || !(pending.action === 'answer' ? updated?.answer : updated?.hint)) {
        throw Error('回执与题目不一致，请重新读取原对话。');
      }
      onUpdate(result);
      store(updated?.answer ? {} : { selected: draft.selected });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ApiRequestError && [400,401,403,404,409,422,429].includes(error.status)) store({ selected: draft.selected });
      setNotice(taskErrorText(error));
    } finally {
      active.current = null;
      setSending(false);
    }
  }
  const answer = item.answer;
  const selected = answer?.selectedIndex ?? draft.selected;
  return <section aria-label={'第 ' + (index + 1) + ' 题'}>
    <fieldset disabled={readOnly || disabled || Boolean(answer || draft.pending)}>
      <legend>{index + 1}. {item.prompt}</legend>
      {item.options.map((option, i) => <label key={i} data-correct={answer && i === answer.correctIndex}>
        <input type="radio" name={key} checked={selected === i} onChange={() => { store({ selected: i }); setNotice(''); }}/>
        <span>{option}{answer?.correctIndex === i && ' ✓ 正确项'}</span>
      </label>)}
    </fieldset>
    {item.hint && <p className="assistant-quick-hint">提示 · {item.hint}</p>}
    {answer ? <div role="status">
      <b>{answer.correct ? '回答正确' : '再看看这个条件'} · {answer.hintUsed ? '看过提示，辅助作答' : '本题独立作答，未查看提示'}</b>
      {answer.optionFeedback && answer.optionFeedback !== answer.explanation && <p>{answer.optionFeedback}</p>}
      <p>{answer.explanation}</p>
    </div> : !readOnly && <>
      {volatile && <small>本机无法保存，刷新前请先核对。</small>}
      {!volatile && selected != null && !draft.pending && <small>选择已保存在本机，尚未提交。</small>}
      {notice && <p role="alert">{notice}</p>}
      <div className="assistant-quick-controls">
        {draft.pending ? <button type="button" disabled={disabled} onClick={() => void send(draft.pending!.action)}>核对原操作</button> : <>
          {!item.hint && <button type="button" disabled={disabled} onClick={() => void send('hint')}>看提示</button>}
          <button type="button" disabled={disabled || selected == null} onClick={() => void send('answer')}>提交本题</button>
        </>}
      </div>
    </>}
  </section>;
}
