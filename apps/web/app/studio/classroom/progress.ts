'use client';
import * as React from 'react';
import { classroomStepUnits, type ClassroomSessionView as Session } from '@study-agent/contracts';
import { apiRequest, ApiRequestError } from '../../../lib/api';

type Patch = Partial<Pick<Session, 'cursor' | 'revealed' | 'sentenceCursor' | 'projectDraft'>> & { completed?: boolean };
type Change = Patch | ((latest: Session) => Patch);
type Attempt = { base: Session; patch: Patch; previous?: boolean };
type State = 'saved' | 'saving' | 'failed' | 'checking' | 'conflict';
const sameSession = (a: Session, b: Session) => a.id === b.id && a.ownerUserId === b.ownerUserId &&
  a.studentId === b.studentId && a.contentFingerprint === b.contentFingerprint && a.lessonId === b.lessonId &&
  a.studioCourseId === b.studioCourseId && a.sourceCourseId === b.sourceCourseId && a.sourceCheckId === b.sourceCheckId;
const samePosition = (a: Session, b: Session) => a.cursor === b.cursor && (a.sentenceCursor ?? 0) === (b.sentenceCursor ?? 0) &&
  a.revealed === b.revealed && a.projectDraft === b.projectDraft && a.status === b.status;

function command({ base, patch }: Attempt) {
  const cursor = patch.cursor ?? base.cursor;
  const sentence = patch.sentenceCursor ?? (cursor === base.cursor ? base.sentenceCursor ?? 0 : 0);
  const unit = classroomStepUnits(base, base.lesson.steps[cursor])[sentence];
  return { expectedRevision: base.revision, cursor, revealed: base.revealed, ...patch,
    ...(base.presentation ? { presentationVersion: base.presentation.version, unitId: unit?.id } : {}) };
}

// A response lost after commit must not trigger a second write. Match the complete
// expected position and draft, including the revision and frozen subtitle version.
function acknowledged(attempt: Attempt, saved: Session) {
  const { base, patch } = attempt;
  const next = command(attempt);
  return sameSession(base, saved) && saved.revision === base.revision + 1 &&
    saved.presentation?.version === base.presentation?.version && saved.cursor === next.cursor &&
    (saved.sentenceCursor ?? 0) === (patch.sentenceCursor ?? (next.cursor === base.cursor ? base.sentenceCursor ?? 0 : 0)) &&
    saved.revealed === Math.max(base.revealed, next.revealed) &&
    saved.status === (patch.completed ? 'completed' : base.status) && saved.projectDraft === (patch.projectDraft ?? base.projectDraft);
}

export function useClassroomProgress(initial: Session, display: (value: Session) => void, stop: () => void) {
  const row = React.useRef(initial);
  const [state, setState] = React.useState<State>('saved');
  const candidate = React.useRef<Session | null>(null);
  const [remote, setRemote] = React.useState<Session | null>(null);
  const [offline, setOffline] = React.useState(false);
  const pending = React.useRef<Attempt | null>(null);
  const queue = React.useRef<Promise<unknown>>(Promise.resolve());
  const waiting = React.useRef(0);
  const sentence = React.useRef<number | null>(null);
  const checking = React.useRef(false);
  const lifetime = React.useRef(new AbortController());
  const callbacks = React.useRef({ display, stop });
  callbacks.current = { display, stop };
  React.useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const update = () => setOffline(!navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      controller.abort();
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  function commit(value: Session) {
    if (lifetime.current.signal.aborted || !sameSession(row.current, value) || value.revision < row.current.revision) return;
    row.current = value;
    callbacks.current.display(sentence.current === null ? value : { ...value, sentenceCursor: sentence.current });
  }
  function conflict(value: Session) {
    if (candidate.current && candidate.current.revision > value.revision) return;
    candidate.current = value;
    setRemote(value);
    callbacks.current.stop();
    setState('conflict');
  }
  // A completed turn can trigger a late session GET. Its copy must neither
  // replace newer progress nor silently become the base revision of our next write.
  function receive(value: Session) {
    const base = row.current;
    if (lifetime.current.signal.aborted || !sameSession(base, value) || value.revision < base.revision) return;
    if (pending.current && (value.revision === base.revision || acknowledged(pending.current, value))) return;
    if (candidate.current || pending.current || value.projectDraft !== base.projectDraft ||
      (base.presentation?.version === value.presentation?.version && !samePosition(base, value))) {
      conflict(value);
      return;
    }
    commit(value);
  }
  async function request(body?: object) {
    const signal = AbortSignal.any([lifetime.current.signal, AbortSignal.timeout(15000)]);
    const saved = await apiRequest<Session>('/learning/classroom/sessions/' + initial.id, {
      signal, cache: 'no-store', headers: { 'X-Study-Actor': initial.ownerUserId },
      ...(body ? { method: 'PATCH', body: JSON.stringify(body) } : {})
    });
    signal.throwIfAborted();
    return saved;
  }
  async function write(attempt: Attempt) {
    pending.current = attempt;
    const saved = await request(command(attempt));
    if (candidate.current || !acknowledged(attempt, saved) || saved.revision < row.current.revision) {
      throw new ApiRequestError('课堂已在其他页面更新，请先核对断点。', 409);
    }
    pending.current = null;
    commit(saved);
    return saved;
  }
  function enqueue(run: () => Promise<Session>, action: 'save' | 'retry' | 'previous' = 'save') {
    const retry = action === 'retry';
    const signal = lifetime.current.signal;
    waiting.current++;
    if (!candidate.current && (!pending.current || retry)) setState(retry ? 'checking' : 'saving');
    const task = queue.current.catch(() => undefined).then(async () => {
      signal.throwIfAborted();
      const queuedPrevious = action === 'previous' && pending.current?.previous;
      if (candidate.current || pending.current && !retry && !queuedPrevious) throw Error('断点未同步，请先重试。');
      try {
        return await run();
      } catch (error) {
        if (!signal.aborted) {
          callbacks.current.stop();
          const conflicted = candidate.current || error instanceof ApiRequestError && error.status === 409;
          if (pending.current && (conflicted || queuedPrevious)) pending.current.previous = false;
          setState(conflicted ? 'conflict' : 'failed');
        }
        throw error;
      }
    }).finally(() => {
      waiting.current--;
      if (!signal.aborted && !waiting.current && !pending.current && !candidate.current) setState('saved');
    });
    queue.current = task;
    return task;
  }
  function save(update: Change) {
    return enqueue(() => write({ base: row.current, patch: typeof update === 'function' ? update(row.current) : update }));
  }
  // Only the sentence inside an already revealed step can run ahead. Never skip
  // a step transition, completion, draft, answer, or the barrier before an interruption.
  async function drain() {
    while (sentence.current !== null) {
      const next = sentence.current;
      if (next !== (row.current.sentenceCursor ?? 0)) await write({ base: row.current, patch: { sentenceCursor: next } });
      if (sentence.current === next) sentence.current = null;
    }
    return row.current;
  }
  function showSentence(index: number) {
    const start = sentence.current === null;
    if (start && index === (row.current.sentenceCursor ?? 0)) return;
    sentence.current = index;
    callbacks.current.display({ ...row.current, sentenceCursor: index });
    if (start) void enqueue(drain).catch(() => { /* The pending position stays visible until recovery. */ });
  }
  async function readBack(attempt: Attempt) {
    const latest = await request();
    if (!sameSession(attempt.base, latest) || latest.revision < row.current.revision) throw Error('课堂版本不匹配。');
    if (candidate.current) throw new ApiRequestError('课堂已在其他页面更新。', 409);
    if (acknowledged(attempt, latest)) {
      pending.current = null;
      commit(latest);
      return true;
    }
    if (latest.revision === attempt.base.revision && samePosition(attempt.base, latest) &&
      latest.presentation?.version === attempt.base.presentation?.version) return false;
    conflict(latest);
    throw new ApiRequestError('课堂已在其他页面更新，请先核对断点。', 409);
  }
  function previous() {
    return enqueue(async () => {
      // A queued click may follow a lost reply. Reconcile only the preceding
      // previous-step write before deriving a new cursor from confirmed state.
      if (pending.current) await readBack(pending.current);
      const base = row.current;
      if (!base.cursor) return base;
      return write({ base, patch: { cursor: base.cursor - 1 }, previous: true });
    }, 'previous');
  }
  async function retry() {
    const attempt = pending.current;
    if (!attempt || checking.current || waiting.current) return;
    checking.current = true;
    try {
      await enqueue(async () => {
        if (!await readBack(attempt)) await write(attempt);
        return drain();
      }, 'retry');
    } catch { /* The recovery control remains available. */ }
    finally { checking.current = false; }
  }
  function adopt() {
    if (!remote || remote !== candidate.current || checking.current || waiting.current || remote.revision < row.current.revision) return false;
    sentence.current = null;
    pending.current = null;
    queue.current = Promise.resolve();
    commit(remote);
    candidate.current = null;
    setRemote(null);
    setState('saved');
    return true;
  }
  const blocked = state === 'failed' || state === 'conflict' || state === 'checking';
  const label = state === 'conflict' ? '断点冲突' : state === 'failed' ? '断点未同步' : state === 'checking' ? '正在核对断点' :
    state === 'saving' ? '正在同步断点' : offline ? '已离线，上次断点已保存' : '断点已同步';
  return { row, queue, receive, save, previous, showSentence, state, blocked, label, retry, remote, adopt, offline,
    unsettled: () => Boolean(waiting.current || pending.current || candidate.current) };
}
