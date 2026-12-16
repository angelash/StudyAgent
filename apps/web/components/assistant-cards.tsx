'use client';
import * as React from 'react';
import { createPortal } from 'react-dom';
import type { AssistantArtifactPreflight, AssistantHistoryMessage, AssistantNote, AssistantNotePage,
  AssistantNoteReceipt, AssistantNoteSummary } from '@study-agent/contracts';
import { apiRequest } from '../lib/api';
import { WorkspaceDialog } from '../app/studio/workspace-dialog';
import { ReviewDeck, type ReviewCard } from './review-deck';

type Props = {
  ownerId: string; sessionId: string; initialIds: string[]; messages: AssistantHistoryMessage[];
  assessmentBlock?: { message: string }; onClose: () => void; onLocate: (id: string) => void;
};
type Source = { preview: AssistantArtifactPreflight; card: ReviewCard; note?: AssistantNote };
const prefix = '复习卡 · ';
const objective = '根据原问题回忆助教解释，翻卡后逐字核对原回答。';
function selection(id: string) {
  return { kind: 'verbatim_note', selection: { messageIds: [id], includeLinkedQuestions: true }, objective };
}

export function AssistantCardsPanel(props: Props) {
  const { ownerId, sessionId, initialIds, messages, onClose, onLocate, assessmentBlock } = props;
  const base = '/ai/assistant/sessions/' + encodeURIComponent(sessionId) + '/artifacts';
  const notes = base + '/notes';
  const [sources, setSources] = React.useState<Source[]>([]);
  const [list, setList] = React.useState<AssistantNotePage | null>(null);
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
  const [checked, setChecked] = React.useState(false);
  const operation = React.useRef<AbortController | null>(null);
  const current = sources.length === 1 ? sources[0] : null;
  const available = messages.filter(message => message.sessionId === sessionId && message.sender === 'assistant');
  const active = !assessmentBlock && sources.length > 0;
  const scope = JSON.stringify([ownerId, sessionId]);
  const deckKey = JSON.stringify([scope, sources.map(source => source.preview.fingerprint)]);
  function call<T>(path: string, signal: AbortSignal, data?: object) {
    return apiRequest<T>(path, { signal, cache: 'no-store', headers: { 'X-Study-Actor': ownerId },
      ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}) });
  }
  async function run(work: (signal: AbortSignal) => Promise<void>) {
    if (operation.current || assessmentBlock) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true); setError('');
    try { await work(controller.signal); }
    catch (reason) { if (!controller.signal.aborted) setError((reason as Error).message); }
    finally {
      if (operation.current === controller) { operation.current = null; setBusy(false); }
    }
  }
  async function verify(id: string, signal: AbortSignal, note?: AssistantNote): Promise<Source> {
    const preview = await call<AssistantArtifactPreflight>(base + '/preflight', signal, selection(id));
    const origin = preview.origin;
    const reply = origin.messages.find(m => m.id === id && m.sender === 'assistant');
    if (!reply || origin.sessionId !== sessionId || !preview.fits ||
      note && (note.sourceFingerprint !== preview.fingerprint || note.objective !== objective)) {
      throw Error(preview.blocked?.message ?? '原解释或教学范围已变化，请回到原会话核对。');
    }
    const question = origin.messages.find(m => m.sender === 'user' && m.id === reply.inReplyTo);
    const card = { id: preview.fingerprint, prompt: question?.content ?? '试着复述这条回答的关键思路。',
      answer: reply.content, source: ['助教原回答', reply.modelName ?? reply.modelId,
        origin.course?.itemTitle ?? origin.lecture?.lectureTitle, ...reply.sourceReferences.map(ref => ref.title)]
        .filter(Boolean).join(' · '), onLocate: () => onLocate(reply.id) };
    return { preview, card, note };
  }
  async function read(id: string, signal: AbortSignal) {
    const note = await call<AssistantNote>(notes + '/' + encodeURIComponent(id), signal);
    const ids = note.origin.selection.requestedMessageIds;
    if (note.origin.sessionId !== sessionId || ids.length !== 1 || !note.title.startsWith(prefix) ||
      note.revision !== (note.status === 'confirmed' ? 1 : 0)) throw Error('请在私人笔记中核对这份修改过的稿件。');
    return verify(ids[0], signal, note);
  }
  function show(items: Source[]) {
    setSources(items); setList(null); setChecked(false);
  }
  function preview(id: string) {
    return run(async signal => {
      const source = await verify(id, signal);
      if (!signal.aborted) show([source]);
    });
  }
  function library(cursor?: string) {
    return run(async signal => {
      const params = new URLSearchParams({ pageSize: '10', titlePrefix: prefix });
      if (cursor) params.set('cursor', cursor);
      const page = await call<AssistantNotePage>(notes + '?' + params, signal);
      if (signal.aborted) return;
      setSources([]); setList(old => cursor && old ? { ...page, items: [...old.items, ...page.items] } : page);
    });
  }
  function open(items: AssistantNoteSummary[]) {
    return run(async signal => {
      const cards = new Map<string, Source>();
      for (const item of items) {
        signal.throwIfAborted();
        const source = await read(item.id, signal);
        cards.set(source.card.id, source);
      }
      if (!signal.aborted) show([...cards.values()]);
    });
  }
  function save(source: Source) {
    return run(async signal => {
      const { note, preview, card } = source;
      const messageId = preview.origin.selection.requestedMessageIds[0];
      // Reusing the same frozen source recovers a lost response without creating another note.
      const receipt = note ? await call<AssistantNoteReceipt>(notes + '/' + encodeURIComponent(note.id) + '/confirm', signal, {
        requestKey: 'confirm-card-' + note.contentFingerprint, expectedRevision: note.revision,
        contentFingerprint: note.contentFingerprint, acknowledgeReview: true
      }) : await call<AssistantNoteReceipt>(notes, signal, {
        ...selection(messageId), title: prefix + Array.from(card.prompt.replace(/\s+/gu, ' ')).slice(0, 54).join(''),
        preflightFingerprint: preview.fingerprint, requestKey: 'card-' + preview.fingerprint
      });
      const saved = await read(receipt.noteId, signal);
      if (!signal.aborted) show([saved]);
    });
  }
  React.useEffect(() => {
    const id = initialIds[0];
    if (id && available.some(message => message.id === id)) void preview(id);
    else void library();
    return () => { operation.current?.abort(); operation.current = null; };
  }, [sessionId, ownerId, assessmentBlock?.message]);
  const adopted = list?.items.filter(item => item.status === 'confirmed') ?? [];
  return createPortal(<WorkspaceDialog onClose={onClose} busy={busy}>
    <div className="sa-card-overlay"><section role="dialog" aria-modal="true" aria-label="会话复习卡" className="sa-card-sheet">
      <header><h2>会话复习卡</h2><button type="button" onClick={onClose}>关闭复习卡</button></header>
      {assessmentBlock ? <p role="status">{assessmentBlock.message}</p> : <>
        <p>用原问题练习回忆，翻面核对助教原回答。复习卡会保存在这段对话的私人笔记中。</p>
        {busy && <p role="status">正在核对原解释和复习卡…</p>}
        {error && <p role="alert">{error}</p>}
        {active && <ReviewDeck key={deckKey} scope={scope} cards={sources.map(source => source.card)}/>}
        {current && current.note?.status !== 'confirmed' && <>
          <details><summary>核对完整原文和出处</summary>
            {current.preview.origin.messages.map(message => <div key={message.id}>
              <strong>{message.sender === 'assistant' ? '助教原回答' : '原问题'}</strong>
              <p className="sa-card-original">{message.content}</p>
              {message.sourceReferences.map(ref => <p key={ref.key}>{ref.title} {ref.quote}</p>)}
            </div>)}
          </details>
          {current.note && <label><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)}/>
            我已核对原问题和回答</label>}
          <button type="button" className="sa-review-solid" disabled={busy || !!current.note && !checked}
            onClick={() => void save(current)}>{current.note ? '采用复习卡' : '保存复习卡草稿'}</button>
        </>}
        {current?.note?.status === 'confirmed' && <p role="status">已采用这张复习卡</p>}
        {!list && <button type="button" disabled={busy} onClick={() => void library()}>查看会话卡片</button>}
        {list && <>
          {adopted.length > 1 && <button type="button" className="sa-review-solid" disabled={busy}
            onClick={() => void open(adopted)}>连续复习已加载的 {adopted.length} 张卡</button>}
          {!list.items.length && <p>这段会话还没有保存复习卡。</p>}
          <ol>{list.items.map(item => <li key={item.id}><button type="button" disabled={busy} onClick={() => void open([item])}>
            {item.title}<small>{item.status === 'confirmed' ? '已采用' : '待核对'}</small></button></li>)}</ol>
          {list.nextCursor && <button type="button" disabled={busy} onClick={() => void library(list.nextCursor!)}>更多复习卡</button>}
          {available.length > 0 && <details><summary>从当前显示的回答制作复习卡</summary>
            <ol>{available.map(message => <li key={message.id}><button type="button" disabled={busy}
              onClick={() => void preview(message.id)}>{message.content.slice(0, 80)}</button></li>)}</ol></details>}
        </>}
      </>}
    </section></div>
  </WorkspaceDialog>, document.body);
}
