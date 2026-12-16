'use client';

import * as React from 'react';
import type { AssistantHistoryPage, AssistantHistorySearch, AssistantLocation, AssistantTurnView, StudioSubject } from '@study-agent/contracts';
import { internalAssistantHref } from '../../lib/assistant-course-navigation';
import { learningContextIssue } from '../../lib/learning-context';
import { taskErrorText, taskRequest } from '../../lib/model-task-feedback';
import './conversation-history.css';

type Props = { studentId: string; subject: StudioSubject; query: string };
type Row = AssistantHistorySearch['sessions'][number];
const status: Record<AssistantTurnView['status'], string> = {
  queued: '排队中', running: '回答中', validating: '正在核对回答', completed: '已回答',
  failed: '回答失败', cancelled: '已取消', cancelling: '正在取消',
};

function sameScope(location: AssistantLocation, sessionId: string, scope: Props) {
  return location.sessionId === sessionId && location.studentId === (scope.studentId || null) &&
    location.subject === (scope.studentId ? scope.subject : null);
}

function activityHref(location: AssistantLocation) {
  const href = internalAssistantHref(location.href);
  if (!href) return null;
  const url = new URL(href, 'https://study.invalid');
  const params = url.searchParams;
  if (learningContextIssue(url.search) || (params.get('student') ?? params.get('studentId')) !== location.studentId ||
    params.get('subject') !== location.subject) return null;
  if (!location.studentId && !params.has('audience')) params.set('courseScope', 'adult');
  return url.pathname + url.search + url.hash;
}

export function ConversationHistory(props: Props) {
  // Reset the page, selected message and pending reads together when the learner or search changes.
  const query = props.query.trim();
  return <Results key={JSON.stringify([props.studentId, props.subject, query])} {...props} query={query}/>;
}

function Results(scope: Props) {
  const { studentId, subject, query } = scope;
  const [page, setPage] = React.useState(1);
  const [attempt, retry] = React.useReducer(n => n + 1, 0);
  const [result, setResult] = React.useState<AssistantHistorySearch>();
  const [error, setError] = React.useState('');
  const [selected, select] = React.useState('');
  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const params = new URLSearchParams(studentId ? { studentId, subject } : { audience: 'self' });
    params.set('query', query);
    params.set('page', String(page));
    setError('');
    setResult(undefined);
    select('');
    const timer = window.setTimeout(() => {
      void taskRequest<AssistantHistorySearch>('/ai/assistant/history?' + params, { signal }).then(data => {
        if (signal.aborted) return;
        if (data.page !== page || data.sessions.some(row => !sameScope(row.location, row.sessionId, scope) ||
          row.lastTurn && row.lastTurn.sessionId !== row.sessionId)) throw Error('对话范围已变化，请重新读取。');
        if (page > 1 && !data.sessions.length) setPage(1);
        else setResult(data);
      }).catch(reason => { if (!signal.aborted) setError(taskErrorText(reason)); });
    }, query && page === 1 ? 200 : 0);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [studentId, subject, query, page, attempt]);
  if (error) return <div role="alert">{error} <button className="workspace-button" onClick={retry}>重新读取对话</button></div>;
  if (!result || result.page !== page) return <p role="status">正在读取对话…</p>;
  if (!result.sessions.length) return <p role="status">{query ? '没有匹配的对话' : '当前学习范围还没有对话'}</p>;
  const pages = Math.ceil(result.total / result.pageSize);
  return <section className="conversation-history" aria-label="已保存的对话">
    <p role="status">共 {result.total} 段对话</p>
    {result.sessions.map(row => <article key={row.sessionId}>
      <button className="sa-history" type="button" aria-expanded={selected === row.sessionId}
        onClick={() => select(selected === row.sessionId ? '' : row.sessionId)}>
        <time dateTime={row.lastAt}>{new Date(row.lastAt).toLocaleString('zh-CN')}</time>
        <span><strong>{row.preview}</strong><small>{row.lastTurn && status[row.lastTurn.status] + ' · '}
          {row.messageCount} 条消息 · {selected === row.sessionId ? '收起' : '查看对话'}</small></span>
      </button>
      {selected === row.sessionId && <Transcript row={row} scope={scope}/>}
    </article>)}
    {pages > 1 && <nav aria-label="对话分页">
      <button className="workspace-button" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页会话</button>
      <span>第 {page} / {pages} 页</span>
      <button className="workspace-button" disabled={page >= pages} onClick={() => setPage(page + 1)}>下一页会话</button>
    </nav>}
  </section>;
}

function Transcript({ row, scope }: { row: Row; scope: Props }) {
  const [result, setResult] = React.useState<AssistantHistoryPage>();
  const [cursor, setCursor] = React.useState('');
  const [attempt, retry] = React.useReducer(n => n + 1, 0);
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(true);
  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const params = new URLSearchParams({ pageSize: '25' });
    if (cursor) params.set('cursor', cursor);
    else if (scope.query && row.matchId) params.set('anchor', row.matchId);
    setBusy(true);
    setError('');
    const url = '/ai/assistant/sessions/' + encodeURIComponent(row.sessionId) + '/messages/page?' + params;
    void taskRequest<AssistantHistoryPage>(url, { signal }).then(data => {
      if (signal.aborted) return;
      if (!sameScope(data.location, row.sessionId, scope) || data.messages.some(m => m.sessionId !== row.sessionId) ||
        params.has('anchor') && !data.messages.some(m => m.id === row.matchId)) throw Error('原消息和当前对话不一致，请重新读取。');
      const messages = [...data.messages].reverse();
      setResult(old => ({ ...data, messages: cursor && old ? [...messages, ...old.messages] : messages }));
    }).catch(reason => {
      if (signal.aborted) return;
      setResult(undefined);
      setError(taskErrorText(reason));
    }).finally(() => { if (!signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [row.sessionId, row.matchId, scope.studentId, scope.subject, scope.query, cursor, attempt]);
  const href = result && activityHref(result.location);
  return <section className="conversation-transcript" aria-label="对话原文">
    {busy && <p role="status">正在读取原文…</p>}
    {error && <p role="alert">{error} <button className="workspace-button" onClick={() => { setCursor(''); retry(); }}>重新读取原文</button></p>}
    {result?.nextCursor && <button className="workspace-button" disabled={busy} onClick={() => setCursor(result.nextCursor!)}>更早的消息</button>}
    {result?.messages.map(m => <p key={m.id} data-match={Boolean(scope.query && m.id === row.matchId)}>
      <b>{m.sender === 'assistant' ? '助教' : '我'}</b>{m.content}
    </p>)}
    {result && !result.messages.length && <p>这次提问还没有已保存的消息。</p>}
    {href && <a className="workspace-button" href={href}>回到相关学习位置</a>}
  </section>;
}
