'use client';
import { LoginLink } from '../../../components/login-link';
import * as React from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type { EvidenceFeedback, TeacherStudentAssignment } from '@study-agent/contracts';
import { apiRequest } from '../../../lib/api';
import { loadLearners } from '../../../lib/learners';
import { Child, subjectNames } from '../../../lib/learning';
import { StudyNav } from '../../../components/study-nav';
import { learningContextIssue } from '../../../lib/learning-context';
import { refreshSessionUser, useSessionStatus } from '../../../lib/session-user';
import { StudentLearningAccess, StudentProgressInbox } from '../../../components/student-learning-access';
import '../../student/assessment/studio.css';
import './access.css';

type Assignment = TeacherStudentAssignment & { displayName: string; principal: string };
const feedbackStates = { open: '已收到', investigating: '核查中', resolved: '已处理', dismissed: '已说明处理依据' };
const send = <T,>(path: string, body?: unknown) => apiRequest<T>(path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) });
export default function FamilyAccess() {
  return <React.Suspense fallback={<p role="status">正在确认学习档案…</p>}><FamilyAccessPage /></React.Suspense>;
}

function FamilyAccessPage() {
  const { user: identity, status } = useSessionStatus();
  const params = useSearchParams(), search = params.toString();
  const requested = params.get('studentId') ?? params.get('student');
  const independent = params.get('courseScope') === 'adult' || params.get('audience') === 'independent';
  const issue = learningContextIssue(search) ??
    (requested === '' || independent ? '所选学习档案不可访问，请从学习档案重新选择。' : null);
  React.useEffect(() => { if (identity?.role === 'student') window.location.replace('/student/today'); }, [identity]);
  return <main className="learning-studio"><StudyNav current="family" /><section className="workspace-page family-access">
    <Link className="workspace-back" href="/studio/profiles">← 返回学习档案</Link><h1>授权与学习码</h1>
    <p className="workspace-page-intro">管理孩子本人的学习码与设备、教师复核权限和监护人邀请，并查看每条反馈的处理依据。</p>
    {issue ? <div className="workspace-error" role="alert"><p>{issue}</p></div> :
      status === 'unavailable' ? <div role="alert">暂时无法确认登录身份。<button onClick={()=>void refreshSessionUser()}>重新确认身份</button></div> :
      identity === undefined ? <p role="status">正在确认学习身份…</p> : !identity ? <LoginLink>先登录接收邀请的账号 ↗</LoginLink> :
      !['parent','admin'].includes(identity.role) ? <p role="alert">请使用监护人账号管理学习授权。</p> :
      <GuardianAccess key={JSON.stringify([identity.id, identity.role, search])} userId={identity.id} requested={requested} />}
  </section></main>;
}

function GuardianAccess({ userId, requested }: { userId: string; requested: string | null }) {
  const [loadError, setLoadError] = React.useState('');
  const [children, setChildren] = React.useState<Child[]>([]), [studentId, setStudentId] = React.useState('');
  const [assignments, setAssignments] = React.useState<Assignment[]>([]), [feedback, setFeedback] = React.useState<EvidenceFeedback[]>([]), [feedbackTotal, setFeedbackTotal] = React.useState(0), [page, setPage] = React.useState(1);
  const [principal, setPrincipal] = React.useState(''), [recipient, setRecipient] = React.useState(''), [invitation, setInvitation] = React.useState<{ code: string; expiresAt: string; recipient: string } | null>(null), [inviteCode, setInviteCode] = React.useState('');
  const [busy, setBusy] = React.useState(false), [loading, setLoading] = React.useState(true), [error, setError] = React.useState(''), [notice, setNotice] = React.useState(''), [revision, setRevision] = React.useState(0);
  React.useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setLoadError(''); setError(''); setChildren([]); setStudentId('');
    // The session hook has completed identity revalidation before any shared learner read starts.
    loadLearners(controller.signal, { actorId: userId }).then(list => {
      if (controller.signal.aborted) return;
      if (requested !== null && !list.some(c => c.id === requested)) {
        setLoadError('所选学习档案不可访问，请从学习档案重新选择。'); return;
      }
      setChildren(list); setStudentId(requested ?? list[0]?.id ?? '');
    }).catch(() => {
      if (!controller.signal.aborted) setLoadError('暂时无法读取学习档案，请核对账号后重试。');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [userId, requested, revision]);
  React.useEffect(() => { if (!studentId) return; let alive = true; setAssignments([]); setFeedback([]); setInvitation(null);
    Promise.all([send<Assignment[]>(`/students/${studentId}/reviewers`), send<{ rows: EvidenceFeedback[]; total: number }>(`/learning/feedback?studentId=${studentId}&page=${page}`)])
      .then(([list, data]) => { if (alive) { setAssignments(list); setFeedback(data.rows); setFeedbackTotal(data.total); } }).catch((e) => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [studentId, page]);
  async function run(fn: () => Promise<void>) { setBusy(true); setError(''); setNotice(''); try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : '操作未完成，请重试'); } finally { setBusy(false); } }
  const child = children.find((c) => c.id === studentId);
  if (loading) return <p role="status">正在读取档案…</p>;
  if (loadError)
    return <div className="workspace-error" role="alert"><p>{loadError}</p>
      <button onClick={() => setRevision(v => v+1)}>重新读取档案</button></div>;
  return <>
    {error && <div className="workspace-error" role="alert"><p>{error}</p></div>}{notice && <p className="access-notice" role="status">{notice}</p>}
    {children.length > 0 && <div className="workspace-page-controls"><label>孩子的档案<select value={studentId} disabled={busy} onChange={(e) => {
      window.history.replaceState(null, '', '/parent/access?' + new URLSearchParams({ studentId: e.target.value }));
    }}>{children.map((c) => <option key={c.id} value={c.id}>{c.nickname} · {c.grade}年级</option>)}</select></label></div>}
    {child && <><StudentLearningAccess studentId={studentId} nickname={child.nickname} /><StudentProgressInbox studentId={studentId} /><section className="access-section"><h2>教师复核授权</h2><p>获授权教师可以查看{child.nickname}已完成评测和练习中的作答，按量规复核并处理反馈。你可以随时撤销此权限。</p>
      <form onSubmit={(event) => { event.preventDefault(); void run(async () => { await send(`/students/${studentId}/reviewers`, { principal }); setPrincipal(''); setAssignments(await send<Assignment[]>(`/students/${studentId}/reviewers`)); setNotice('教师复核权限已保存。'); }); }}><label>已开通教师身份的账号<input required minLength={3} maxLength={254} value={principal} disabled={busy} onChange={(e) => setPrincipal(e.target.value)} autoComplete="off" placeholder="填写教师的登录账号" /></label><button className="studio-primary" disabled={busy || principal.trim().length < 3}>授予复核权限 →</button></form>
      <div className="access-assignments">{assignments.filter((a) => a.status === 'active').map((a) => <article key={a.id}><div><strong>{a.displayName}</strong><p>{a.principal} · {new Date(a.createdAt).toLocaleDateString('zh-CN')} 授权</p></div><button className="studio-secondary" disabled={busy} onClick={() => run(async () => { await send(`/students/${studentId}/reviewers/${a.id}/revoke`, {}); setAssignments(await send<Assignment[]>(`/students/${studentId}/reviewers`)); setNotice('权限已撤销，教师无法再读取或复核这个孩子的作答。'); })}>撤销权限</button></article>)}{!assignments.some((a) => a.status === 'active') && <p>当前尚未授予教师复核权限。</p>}</div>
      {assignments.some((a) => a.status === 'revoked') && <details><summary>已撤销授权记录</summary>{assignments.filter((a) => a.status === 'revoked').map((a) => <p key={a.id}>{a.displayName} · {a.principal} · {a.revokedAt ? new Date(a.revokedAt).toLocaleString('zh-CN') : ''} 已撤销</p>)}</details>}
    </section><section className="access-section"><h2>邀请另一位监护人</h2><p>邀请有效期24小时，只能由你填写的接收账号使用一次。监护人可以管理学习档案、进度和授权。</p>
      <form onSubmit={(event) => { event.preventDefault(); void run(async () => { const result = await send<{ token: string; expiresAt: string; recipientPrincipal: string }>(`/students/${studentId}/invitations`, { recipientPrincipal: recipient }); setInvitation({ code: `study1.${btoa(JSON.stringify({ studentId, token: result.token }))}`, expiresAt: result.expiresAt, recipient: result.recipientPrincipal }); }); }}><label>接收邀请的登录账号<input required minLength={3} maxLength={254} disabled={busy} value={recipient} onChange={(e) => setRecipient(e.target.value)} placeholder="填写另一位监护人的登录账号" /></label><button className="studio-secondary" disabled={busy || recipient.trim().length < 3}>生成一次性邀请码</button></form>
      {invitation && <div className="access-invitation"><strong>交给 {invitation.recipient} 的邀请码</strong><p>有效期至 {new Date(invitation.expiresAt).toLocaleString('zh-CN')}。接收方登录后，在本页下方粘贴接受。</p><textarea aria-label="一次性监护人邀请码" readOnly value={invitation.code} rows={3} onFocus={(e) => e.target.select()} /></div>}
    </section><section className="access-section"><h2>反馈与处理依据</h2><p>在评测报告或练习题下提交反馈后，核查过程和处理说明会保存在这里。</p>{feedback.length ? feedback.map((item) => <article className="access-feedback" key={item.id}><span className="studio-badge">{feedbackStates[item.status]} · {subjectNames[item.subject]}</span><p>{item.message}</p>{item.history.slice(1).map((entry) => <p key={entry.version}><strong>{feedbackStates[entry.status]}</strong>：{entry.note}</p>)}<small>{new Date(item.updatedAt).toLocaleString('zh-CN')}</small></article>) : <p>当前还没有反馈记录。</p>}
      {feedbackTotal > 25 && <div className="access-pages"><button className="studio-secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>上一页</button><span>{page} / {Math.ceil(feedbackTotal / 25)}</span><button className="studio-secondary" disabled={page * 25 >= feedbackTotal} onClick={() => setPage((p) => p + 1)}>下一页</button></div>}
    </section></>}
    <section className="access-section"><h2>接受监护人邀请</h2><form onSubmit={(event) => {
      event.preventDefault();
      void run(async () => {
        const encoded = inviteCode.trim();
        if (!encoded.startsWith('study1.')) throw new Error('请粘贴完整的监护人邀请码');
        let parsed: { studentId: string; token: string };
        try { parsed = JSON.parse(atob(encoded.slice(7))); } catch { throw new Error('邀请码格式有误，请重新复制完整内容'); }
        if (typeof parsed?.studentId !== 'string' || typeof parsed.token !== 'string') throw new Error('邀请码格式有误');
        await send(`/parents/${userId}/bindings`, { studentId: parsed.studentId, inviteToken: parsed.token });
        setInviteCode(''); setRevision(n => n + 1); setNotice('邀请已接受，可以查看孩子的学习记录。');
      });
    }}>
      <label>邀请码<textarea required maxLength={3000} rows={3} value={inviteCode} disabled={busy}
        onChange={e => setInviteCode(e.target.value)} placeholder="粘贴对方发给当前登录账号的完整邀请码" /></label>
      <button className="studio-primary" disabled={busy || !inviteCode.trim()}>接受邀请</button>
    </form></section>
  </>;
}
