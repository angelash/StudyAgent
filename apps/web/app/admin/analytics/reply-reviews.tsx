'use client';
import * as React from 'react';
import { feedbackLabels } from '../../../components/assistant-reply-feedback';
import { apiRequest } from '../../../lib/api';
import './reply-reviews.css';

type Review = { id: string; category: keyof typeof feedbackLabels; submittedAt: string; content: string };
type Decision = { id: string; action: 'restore' | 'withdraw' };
const endpoint = '/ai/reply-reviews';

export function AssistantReplyReviews({ ownerId }: { ownerId: string }) {
  const [rows, setRows] = React.useState<Review[]>();
  const [confirm, setConfirm] = React.useState<Decision>();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const request = React.useRef<AbortController | null>(null);
  const load = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    function clear() {
      request.current?.abort(); request.current = null;
      setRows(undefined); setConfirm(undefined); setBusy(false); setError(''); setNotice('');
    }
    function hide() { if (document.visibilityState === 'hidden') clear(); }
    window.addEventListener('pagehide', clear);
    document.addEventListener('visibilitychange', hide);
    return () => {
      request.current?.abort();
      window.removeEventListener('pagehide', clear); document.removeEventListener('visibilitychange', hide);
    };
  }, [ownerId]);

  async function run(decision?: Decision) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller; setBusy(true); setConfirm(undefined); setError(''); setNotice('');
    const options = { signal: controller.signal, headers: { 'X-Study-Actor': ownerId } };
    try {
      if (decision) {
        const reply = await apiRequest<{ status: string }>(endpoint + '/' + encodeURIComponent(decision.id), {
          ...options, method: 'POST', body: JSON.stringify({ action: decision.action })
        });
        if (controller.signal.aborted) return;
        if (reply.status !== (decision.action === 'restore' ? 'restored' : 'withdrawn')) throw Error('review_changed');
        setRows(previous => previous?.filter(item => item.id !== decision.id));
        setNotice(decision.action === 'restore' ? '已恢复这条回答。' : '已撤回这条回答。');
      } else {
        setRows(undefined);
        const pending = await apiRequest<Review[]>(endpoint, options);
        if (!controller.signal.aborted) setRows(pending);
      }
    } catch {
      if (controller.signal.aborted) return;
      setRows(undefined);
      setError(decision ? '尚未确认处理结果，请重新读取待审核列表。' : '暂时无法读取反馈，请核对管理员身份后重试。');
    } finally {
      if (request.current === controller) {
        request.current = null; setBusy(false);
        if (decision) requestAnimationFrame(() => load.current?.focus());
      }
    }
  }
  return <section className="reply-reviews" aria-label="助教回答审核">
    <h2>助教回答审核</h2>
    <p>仅显示用户主动提交的单条回答。请核对内容后再决定是否恢复。撤回会保留占位，已保存的笔记不会被删除。</p>
    <button ref={load} disabled={busy} onClick={() => void run()}>{rows ? '刷新待审核回答' : '读取待审核回答'}</button>
    {busy && <p role="status">正在核对审核记录…</p>}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {rows?.length === 0 && <p>当前列表没有待审核的回答。</p>}
    {rows?.map(item => <article key={item.id}>
      <header><strong>{feedbackLabels[item.category]}</strong> · <time dateTime={item.submittedAt}>{new Date(item.submittedAt).toLocaleString('zh-CN')}</time></header>
      <p>{item.content}</p>
      {confirm?.id === item.id ? <>
        <p>{confirm.action === 'restore' ? '恢复后，原用户可以重新查看和使用这条回答。' : '撤回后，原用户只能看到撤回提示。'}</p>
        <button disabled={busy} onClick={() => setConfirm(undefined)}>取消</button>
        <button disabled={busy} onClick={() => void run(confirm)}>{confirm.action === 'restore' ? '确认恢复' : '确认撤回'}</button>
      </> : <>
        <button disabled={busy} onClick={() => setConfirm({ id: item.id, action: 'restore' })}>恢复回答</button>
        <button disabled={busy} onClick={() => setConfirm({ id: item.id, action: 'withdraw' })}>撤回回答</button>
      </>}
    </article>)}
  </section>;
}
