'use client';
import * as React from 'react';
import { classroomTurnIntents, classroomTurnStageLabels, type ClassroomSessionView, type ClassroomTurnCommand, type ClassroomTurnIntent, type ClassroomTurnView } from '@study-agent/contracts';
import { ApiRequestError, apiRequest } from '../../../lib/api';
import { ProjectReceipt } from '../../../components/project-receipt';
import { verifyPlatformModel } from '../../../components/xiaojiu-model-picker';
import { teachingProject } from '../../../lib/teaching-project';
import { modelTaskFailure, taskErrorText } from '../../../lib/model-task-feedback';

const active = (turn: ClassroomTurnView | null) => Boolean(turn && ['queued', 'running', 'cancelling'].includes(turn.status));
export function useClassroomTurns({ session, onSession, onNotice, authorize, verifyProjectModel }: { session: ClassroomSessionView;
  authorize: (message: string, action: string) => Record<string, string> | null;
  verifyProjectModel: (id?: string) => Promise<void>;
  onSession: (value: ClassroomSessionView) => unknown; onNotice: (message: string) => void }) {
  const [turn, setTurn] = React.useState<ClassroomTurnView | null>(null), [uncertain, setUncertain] = React.useState<ClassroomTurnCommand | null>(null);
  const [editing, setEditing] = React.useState<ClassroomTurnCommand | null>(null);
  const [working, setWorking] = React.useState(false), [loaded, setLoaded] = React.useState(false);
  const lifetime = React.useRef<AbortSignal | null>(null), submitting = React.useRef(false);
  const latest = React.useRef({ onSession, onNotice }); latest.current = { onSession, onNotice };
  const pending = React.useRef<ClassroomTurnCommand | null>(null), current = React.useRef<ClassroomTurnView | null>(null);
  const path = '/learning/classroom/sessions/' + session.id, storageKey = 'studyagent.classroom.turn.' + session.ownerUserId + '.' + session.id;
  const completed = React.useRef('');
  function keep(command: ClassroomTurnCommand | null) {
    pending.current = command; setUncertain(command);
    if (command) setEditing(null);
    try { if (command) sessionStorage.setItem(storageKey, JSON.stringify(command)); else sessionStorage.removeItem(storageKey); } catch { /* Server records still recover after an acknowledged request. */ }
  }
  function beginEdit() {
    // Keep the receipt through reloads. Unchanged text, position and model reuse the original key.
    setEditing(pending.current); setUncertain(null);
  }
  async function receive(value: ClassroomTurnView, signal?: AbortSignal) {
    if (signal?.aborted) return;
    current.current = value; setTurn(value);
    if (pending.current?.requestKey === value.requestKey) {
      keep(null);
      latest.current.onNotice('');
    }
    if (value.status === 'completed' && completed.current !== value.id) {
      const saved = await apiRequest<ClassroomSessionView>(path, { signal });
      if (signal?.aborted) return;
      completed.current = value.id; latest.current.onSession(saved);
    }
  }
  React.useEffect(() => {
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
    lifetime.current = controller.signal;
    try {
      const raw = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') as ClassroomTurnCommand | null;
      if (raw && typeof raw.requestKey === 'string' && typeof raw.message === 'string' && raw.message.length <= 2000 &&
        typeof raw.modelId === 'string' && (raw.desktopModelId === undefined || (raw.modelId === teachingProject &&
          typeof raw.desktopModelId === 'string' && /^[a-z0-9][a-z0-9._:-]{0,179}$/i.test(raw.desktopModelId)))) {
        pending.current = raw; setUncertain(raw);
      }
    } catch { /* An invalid optional local record is ignored. */ }
    async function refresh() {
      try {
        const values = await apiRequest<ClassroomTurnView[]>(path + '/turns', { signal: controller.signal });
        if (controller.signal.aborted) return;
        const value = values.find(value => value.requestKey === pending.current?.requestKey) ?? [...values].reverse().find(value => active(value)) ?? values.at(-1);
        if (value) await receive(value, controller.signal);
        setLoaded(true);
      } catch (error) { if (!controller.signal.aborted) latest.current.onNotice((error as Error).message); }
      // A running answer is read twice a second so its draft keeps pace with the model; otherwise the original cadence.
      if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), current.current?.status === 'running' ? 500 : active(current.current) ? 1200 : 5000);
    }
    void refresh();
    return () => { controller.abort(); if (timer) clearTimeout(timer); };
    // Identity scopes both server records and the optional local receipt. Exiting stops polling, not the saved task.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, storageKey]);
  async function verify(modelId: string, desktopModelId?: string) {
    if (modelId === teachingProject) await verifyProjectModel(desktopModelId ?? '');
    else await verifyPlatformModel(session.ownerUserId, modelId);
  }
  async function send(command: ClassroomTurnCommand) {
    const signal = lifetime.current;
    if (!signal || signal.aborted || submitting.current) return null;
    const recovering = pending.current?.requestKey === command.requestKey || editing?.requestKey === command.requestKey;
    submitting.current = true; setWorking(true);
    let submitted = false;
    try {
      // A receipt can be read even if the original model or grant has since become unavailable.
      if (recovering) {
        const rows = await apiRequest<ClassroomTurnView[]>(path + '/turns', { signal }).catch(() => []);
        if (signal.aborted) return null;
        const saved = rows.find(row => row.requestKey === command.requestKey);
        if (saved) {
          setEditing(null);
          await receive(saved, signal);
          return saved;
        }
      }
      await verify(command.modelId, command.desktopModelId);
      if (signal.aborted || active(current.current) || current.current?.requestKey === command.requestKey) return null;
      let headers: Record<string, string> | undefined;
      if (command.modelId === teachingProject) {
        const grant = authorize(`模型 ${command.desktopModelId ?? '跟随小九桌面'}\n${command.message}`, recovering
          ? '找回原问题，若未受理将按原请求发送' : '发送课堂提问');
        if (!grant) return null;
        headers = grant;
      }
      keep(command); submitted = true;
      const value = await apiRequest<ClassroomTurnView>(path + '/turns', { method: 'POST', headers, signal, body: JSON.stringify(command) });
      await receive(value, signal);
      if (!signal.aborted && value.status !== 'completed') latest.current.onSession(await apiRequest<ClassroomSessionView>(path, { signal }));
      return value;
    } catch (error) {
      if (signal.aborted) return null;
      if (!submitted || pending.current?.requestKey !== command.requestKey) latest.current.onNotice((error as Error).message);
      else if (!recovering && command.modelId === teachingProject && error instanceof ApiRequestError &&
          [400,401,403,404,422,429].includes(error.status) && pending.current?.requestKey === command.requestKey) {
        keep(null);
        latest.current.onNotice(taskErrorText(error));
      } else latest.current.onNotice((error as Error).message + ' 可找回这次提问，或保留内容后修改问题。');
      return null;
    }
    finally { submitting.current = false; setWorking(false); }
  }
  async function control(action: 'cancel' | 'retry') {
    const signal = lifetime.current, value = current.current;
    if (!signal || signal.aborted || submitting.current || !value?.task) return;
    submitting.current = true; setWorking(true);
    try {
      if (action === 'retry') {
        if (value.task.errorCode === 'classroom_project_uncertain') return;
        await verify(value.modelId, value.desktopModelId);
        const fresh = current.current;
        if (signal.aborted || fresh?.id !== value.id || fresh.task?.generation !== value.task.generation ||
          fresh.task.version !== value.task.version || fresh.task.errorCode === 'classroom_project_uncertain') return;
      }
      const headers = action === 'retry' && value.modelId === teachingProject
        ? authorize(`模型 ${value.desktopModelId ?? '跟随小九桌面'}\n${value.message}`, '请先在小九核对上次提问，确认是否重试') : undefined;
      if (headers === null) return;
      await receive(await apiRequest<ClassroomTurnView>(path + '/turns/' + value.id + '/' + action,
        { method: 'POST', headers, signal, body: JSON.stringify({ generation: value.task.generation, version: value.task.version }) }), signal);
    } catch (error) { if (!signal.aborted) latest.current.onNotice((error as Error).message); }
    finally { submitting.current = false; setWorking(false); }
  }
  return { turn, uncertain, editing, working, loaded, active: active(turn), send, control, beginEdit };
}

export function ClassroomIntentPicker({ value, disabled, onChange }: { value: ClassroomTurnIntent; disabled: boolean;
  onChange: (value: ClassroomTurnIntent, prompt: string) => void }) {
  return <div className="cl-intents" role="group" aria-label="调整讲法">{classroomTurnIntents.map(item => <button key={item.id}
    type="button" disabled={disabled} aria-pressed={value === item.id} onClick={() => onChange(item.id, item.prompt)}>{item.label}</button>)}</div>;
}

/**
 * 232 §5 step two: the server sends the part of the reply that has passed the output guard; this reveals it word by word
 * between reads. It is a draft: the saved answer appears in the conversation once the whole output is checked.
 */
function DraftReply({ text }: { text: string }) {
  const [shown, setShown] = React.useState('');
  React.useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { setShown(text); return; }
    const timer = setInterval(() => setShown(current => {
      if (!text.startsWith(current)) return '';
      if (current.length >= text.length) return current;
      return text.slice(0, current.length + Math.max(1, Math.ceil((text.length - current.length) / 12)));
    }), 40);
    return () => clearInterval(timer);
  }, [text]);
  return <div className="cl-turn-draft"><p aria-live="off">{shown}</p><small>回答生成中，整段检查通过后保存到对话里。</small></div>;
}

export function ClassroomTurnStatus({ state, onReturn, onEdit }: { state: ReturnType<typeof useClassroomTurns>; onReturn: (turn: ClassroomTurnView) => void;
  onEdit: (command: ClassroomTurnCommand) => void }) {
  const { turn, uncertain, working } = state;
  const projectUncertain = turn?.task?.errorCode === 'classroom_project_uncertain';
  const labels = { queued: '提问已排队，等待老师回答', running: '老师正在思考', completed: '回答已保存', failed: '这次回答未完成', cancelled: '这次插问已取消', cancelling: '正在停止这次回答' };
  return <div className="cl-turn-status" aria-live="polite">
    {uncertain && <section><b>找回刚才的提问</b><p>{uncertain.message}</p>
      {uncertain.modelId === teachingProject && <small>小九 · StudyAgent 项目 · {uncertain.desktopModelId ?? '跟随小九桌面'}</small>}
      <small>网络回执可能丢失，找回时会沿用同一次提问。</small><div>
      <button type="button" disabled={working} onClick={() => void state.send(uncertain)}>找回这次提问</button>
      <button type="button" disabled={working} onClick={() => { onEdit(uncertain); state.beginEdit(); }}>保留文字，修改提问</button></div></section>}
    {turn?.status === 'completed' && <section className="cl-turn-saved" data-status={turn.status} key={turn.id}>
      <b>{labels.completed}</b>
      <button type="button" disabled={working} onClick={() => onReturn(turn)}>回到原句继续</button>
      {turn.projectReceipt && <div style={{ gridColumn: '1 / -1' }}><ProjectReceipt receipt={turn.projectReceipt}/></div>}
      <details>
        <summary>查看原问题与讲解位置</summary>
        <small>{turn.modelName} · {turn.position.stepTitle} · 第 {turn.position.sentenceCursor + 1} 句</small>
        <p className="cl-turn-resume">“{turn.position.sentenceText}”</p>
        <p>{turn.message}</p>
      </details>
    </section>}
    {turn && turn.status !== 'completed' && <section data-status={turn.status}>
      <b>{turn.status === 'running' && turn.stage ? '老师正在' + classroomTurnStageLabels[turn.stage] : labels[turn.status]}</b>
      <p>{turn.message}</p><small>{turn.modelName} · {turn.position.stepTitle} · 第 {turn.position.sentenceCursor + 1} 句</small>
      {turn.status === 'running' && turn.draft && <DraftReply text={turn.draft}/>}
      {(turn.status === 'failed' || projectUncertain) && <small>{modelTaskFailure(turn.task?.errorCode) ??
        '问题和原句位置已保留。可重试这次提问，或回到原句继续学习。'}</small>}
      {turn.modelId === teachingProject && !projectUncertain && (state.active || turn.status === 'cancelled') &&
        <small>取消等待后，小九仍可能继续处理。请先在小九核对结果。</small>}
      <div>{state.active && turn.status !== 'cancelling' && <button type="button" disabled={working} onClick={() => void state.control('cancel')}>取消这次回答</button>}
        {!projectUncertain && ['failed', 'cancelled'].includes(turn.status) &&
          <button type="button" disabled={working || state.active} onClick={() => void state.control('retry')}>重试这次提问</button>}
        {['failed','cancelled'].includes(turn.status) && <button type="button" disabled={working} onClick={() => onReturn(turn)}>回到原句继续</button>}</div>
      {state.active && <small>可以离开或刷新页面，回来后会继续显示这次回答。</small>}</section>}
  </div>;
}
