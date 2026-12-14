'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { apiRequest, setAuthToken, setCurrentUser } from '../../../lib/api';
import { refreshSessionUser, SessionUser } from '../../../lib/session-user';
import { workspaceLoginDestination } from '../../../lib/workspace-navigation';
import { LoginSwitchLink } from '../../../components/login-link';
import '../../../components/learning-login.css';
type RegistrationStatus = { mode: 'open' | 'invite' | 'closed'; inviteRequired: boolean };
export default function ParentLoginPage() {
  const router = useRouter();
  const [ready, setReady] = React.useState(false);
  React.useEffect(() => setReady(true), []);
  const [principal, setPrincipal] = React.useState(''), [credential, setCredential] = React.useState('');
  const [registering, setRegistering] = React.useState(false), [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
  const [invite, setInvite] = React.useState(''), [registration, setRegistration] = React.useState<RegistrationStatus | null>(null);
  const [statusFailed, setStatusFailed] = React.useState(false), [retry, setRetry] = React.useState(0);
  React.useEffect(() => {
    const controller = new AbortController();
    setStatusFailed(false);
    apiRequest<RegistrationStatus>('/auth/registration', { signal: controller.signal, cache: 'no-store' })
      .then(status => {
        if (controller.signal.aborted) return;
        if (!['open', 'invite', 'closed'].includes(status.mode) || status.inviteRequired !== (status.mode === 'invite')) {
          setStatusFailed(true); return;
        }
        setRegistration(status);
      }).catch(() => { if (!controller.signal.aborted) setStatusFailed(true); });
    return () => controller.abort();
  }, [retry]);
  const canRegister = registration?.mode === 'open' || registration?.mode === 'invite';
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || registering && !canRegister) return;
    setError(''); setBusy(true);
    try {
      const result = await apiRequest<{ token: string; user: SessionUser }>(registering ? '/auth/register' : '/auth/login', {
        method: 'POST', body: JSON.stringify(registering && registration?.inviteRequired ? { principal, credential, invite } : { principal, credential }),
      });
      setAuthToken(result.token); setCurrentUser(result.user); await refreshSessionUser();
      router.push(workspaceLoginDestination(new URLSearchParams(window.location.search).get('returnTo'), result.user.role));
    } catch (caught) { setError((caught as Error).message); } finally { setBusy(false); }
  }
  return <main className="learning-login"><aside><Link href="/" className="login-brand"><span>学</span>StudyAgent</Link><div><span className="login-eyebrow">FAMILY / 每一步，都看得见</span><h1>先看见孩子，<br /><em>怎样学会。</em></h1><p>从一个具体知识点开始，找到卡住的一步，再通过新题和时间，看看是否真的留下来。</p></div><LoginSwitchLink kind="student" className="login-other">孩子自己来学习？使用学习码进入 ↗</LoginSwitchLink></aside>
    <section aria-busy={busy}><span className="login-eyebrow">家长与教师入口</span><h2>{registering ? '从一份学习档案开始。' : '继续孩子的学习旅程。'}</h2><p>{registering ? '创建家长账号，确认孩子的年级和实际学习进度。' : '登录后查看孩子的知识证据、指导计划和复测记录。'}</p>
      <form onSubmit={submit}><label>登录账号<input required minLength={3} maxLength={254} autoComplete="username" value={principal} disabled={!ready || busy} onChange={e => setPrincipal(e.target.value)} placeholder="账号或邮箱" /></label><label>密码<input type="password" required minLength={10} maxLength={128} autoComplete={registering ? 'new-password' : 'current-password'} value={credential} disabled={!ready || busy} onChange={e => setCredential(e.target.value)} placeholder="至少 10 个字符" /></label>
        {registering && registration?.inviteRequired && <label>邀请码<input required maxLength={128} autoComplete="off" value={invite} disabled={!ready || busy} onChange={e => setInvite(e.target.value)} placeholder="由管理员提供" /></label>}
        {error && <p className="login-error" role="alert">{error}</p>}<button className="login-primary" disabled={!ready || busy}>{busy ? '正在处理…' : registering ? '创建家长账号 →' : '登录，查看学习记录 →'}</button></form>
      {canRegister && <button className="login-switch" disabled={!ready || busy} onClick={() => {
        setRegistering(!registering); setError(''); setInvite('');
      }}>{registering ? '已有账号，去登录' : '首次使用，创建家长账号'}</button>}
      {statusFailed && <div role="status"><p>暂时无法确认注册方式，已有账号仍可登录。</p>
        <button className="login-switch" disabled={busy} onClick={() => setRetry(value => value + 1)}>重新读取注册方式</button>
      </div>}
      {registration?.mode === 'closed' && <p className="login-footnote">当前不开放注册，请联系管理员开通账号。</p>}
      <p className="login-footnote">教师与教研权限由管理员配置。孩子使用家长生成的一次性学习码。</p>
    </section></main>;
}
