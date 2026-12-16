'use client';

import * as React from 'react';
import type {
  CourseCalendarInput, CourseCalendarPreview, PersonalCalendarCourse, PersonalCalendarEvent,
  PersonalCalendarMovePreview, PersonalCalendarPlan, PersonalCalendarView
} from '@study-agent/contracts';
import { ApiRequestError, apiRequest } from '../../lib/api';
import { taskErrorText } from '../../lib/model-task-feedback';
import './personal-calendar.css';

type Props = {
  actorId: string;
  data: PersonalCalendarView;
  openPlanner?: number;
  moveEventId?: string;
  onMoveOpened?: () => void;
  onChanged: (date?: string) => Promise<void>;
};
type Save = { action: 'confirm' | 'move'; date: string; body: Record<string, unknown> };
type Mode = 'plan' | 'move' | null;
type Move = NonNullable<CourseCalendarInput['moves']>[number];
const root = '/learning/studio/personal-calendar/';
const weekdays = ['周一','周二','周三','周四','周五','周六','周日'];
const lengths = [[7,'1 周'],[14,'2 周'],[30,'1 个月'],[60,'2 个月']] as const;
const courseKey = (c: PersonalCalendarCourse) => c.courseKind + ':' + c.courseId;

function today(zone: string) {
  try {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch { return ''; }
}
function after(date: string, count: number) {
  const value = new Date(date + 'T12:00:00Z');
  if (!Number.isFinite(value.getTime()) || !Number.isInteger(count) || Math.abs(count) > 90) return '';
  value.setUTCDate(value.getUTCDate() + count);
  return value.toISOString().slice(0, 10);
}
function available(course: PersonalCalendarCourse, events: PersonalCalendarEvent[]) {
  const planned = new Set(events.filter(e => e.courseId === course.courseId && e.courseKind === course.courseKind &&
    e.status === 'scheduled').map(e => e.lessonId));
  return course.lessons.filter(item => !planned.has(item.lessonId));
}
function zones() {
  return typeof Intl.supportedValuesOf === 'function' ? ['UTC', ...Intl.supportedValuesOf('timeZone')]
    : ['Asia/Shanghai','Asia/Hong_Kong','Asia/Taipei','Asia/Tokyo','Europe/London','America/New_York','UTC'];
}
function readPending(key: string): Save | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (saved && ['confirm','move'].includes(saved.action) && typeof saved.body?.requestKey === 'string' &&
      typeof saved.body?.fingerprint === 'string' && typeof saved.date === 'string') return saved;
  } catch { /* A damaged receipt cannot authorize a write. */ }
  return null;
}

export function PersonalCalendar(props: Props) {
  return <Planner key={props.actorId} {...props}/>;
}

function Planner({ actorId, data, openPlanner, moveEventId, onMoveOpened, onChanged }: Props) {
  const [mode, setMode] = React.useState<Mode>(null);
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState(''), [notice, setNotice] = React.useState('');
  const [refreshDate, setRefreshDate] = React.useState('');
  const key = 'study.personal-calendar.receipt.' + encodeURIComponent(actorId);
  const [pending, setPending] = React.useState(() => readPending(key));
  const [courseId, setCourseId] = React.useState('');
  const course = data.courses.find(c => courseKey(c) === courseId) ?? (!courseId ? data.courses[0] : undefined);
  const lessons = course ? available(course, data.events) : [];
  const [selection, setSelection] = React.useState<string[] | null>(null);
  const lessonIds = lessons.filter(item => selection === null || selection.includes(item.lessonId)).slice(0,100).map(item => item.lessonId);
  const [zone, setZone] = React.useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai');
  const current = today(zone);
  const timeZones = React.useMemo(zones, []);
  const [start, setStart] = React.useState(() => after(current,1));
  const [duration, setDuration] = React.useState(30);
  const [time, setTime] = React.useState('19:00'), [budget, setBudget] = React.useState(45);
  const [days, setDays] = React.useState([1,2,3,4,5,6,7]);
  const [preview, setPreview] = React.useState<CourseCalendarPreview>();
  const [moves, setMoves] = React.useState<Move[]>([]);
  const [dirty, setDirty] = React.useState(false);
  const [eventId, setEventId] = React.useState('');
  const [moveDate, setMoveDate] = React.useState(''), [moveTime, setMoveTime] = React.useState('');
  const [change, setChange] = React.useState<PersonalCalendarMovePreview>();
  const drag = React.useRef<Move | null>(null);
  const [over, setOver] = React.useState('');
  const events = data.events.filter(item => item.status === 'scheduled').sort((a,b) => a.startsAt.localeCompare(b.startsAt));
  const event = events.find(item => item.id === eventId);
  const original = data.plans.find(item => item.id === event?.planId);
  const target = duration > 0 ? after(start, duration - 1) : '';
  const section = React.useRef<HTMLElement>(null);
  const operation = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => operation.current?.abort(), []);
  const disabled = busy || Boolean(pending || refreshDate);
  function invalidate() { setPreview(undefined); setDirty(false); setError(''); }
  function chooseEvent(id: string) {
    const item = events.find(entry => entry.id === id);
    setEventId(id); setMoveDate(item?.localDate ?? ''); setMoveTime(item?.localTime ?? '');
    setChange(undefined);
    setError(item ? '' : '这条安排已变化，请重新选择待改期课节。');
  }
  function open(next: Mode, id?: string) {
    if (disabled) return;
    setMode(next); setError(''); setNotice(''); setChange(undefined); invalidate();
    if (next === 'move' && (id || events.length)) chooseEvent(id || events[0].id);
    if (next) requestAnimationFrame(() => section.current?.scrollIntoView({ block: 'start' }));
  }
  React.useEffect(() => { if (openPlanner) open('plan'); }, [openPlanner]);
  React.useEffect(() => {
    if (!moveEventId || disabled) return;
    open('move', moveEventId);
    onMoveOpened?.();
  }, [moveEventId, disabled]);

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (operation.current) return;
    const controller = new AbortController(); operation.current = controller;
    setBusy(true); setError(''); setNotice('');
    try { await action(controller.signal); }
    catch (reason) { if (!controller.signal.aborted) setError(taskErrorText(reason)); }
    finally { operation.current = null; if (!controller.signal.aborted) setBusy(false); }
  }
  function post<T>(path: string, body: unknown, signal: AbortSignal) {
    return apiRequest<T>(root + path, { method: 'POST', signal, headers: { 'X-Study-Actor': actorId }, body: JSON.stringify(body) });
  }
  function remember(value: Save | null) {
    setPending(value);
    try { if (value) sessionStorage.setItem(key, JSON.stringify(value)); else sessionStorage.removeItem(key); }
    catch { /* Current tab retains the exact request in memory. */ }
  }
  async function reload(date: string) {
    setRefreshDate(date);
    await onChanged(date);
    setRefreshDate('');
    setNotice('已保存，日历已切换到 ' + date + '。');
  }
  function save(command: Save) {
    void run(async signal => {
      remember(command);
      let accepted = false;
      try {
        if (command.action === 'confirm') {
          const result = await post<PersonalCalendarPlan>('confirm', command.body, signal);
          const input = command.body.input as CourseCalendarInput;
          accepted = result.courseId === input.courseId && result.courseKind === input.courseKind;
        } else {
          const result = await post<PersonalCalendarEvent>('move', command.body, signal);
          accepted = result.id === command.body.eventId && result.localDate === command.date && result.localTime === command.body.localTime;
        }
      } catch (reason) {
        if (reason instanceof ApiRequestError && [400,401,403,404,409,422,429].includes(reason.status)) {
          remember(null); invalidate(); setChange(undefined);
          if (reason.status === 409) await onChanged();
        }
        throw reason;
      }
      if (signal.aborted) return;
      if (!accepted) throw Error('回执与原操作不一致，请核对原请求。');
      remember(null); setMode(null); invalidate(); setChange(undefined); setSelection(null); setMoves([]);
      await reload(command.date);
    });
  }
  function plan() {
    if (!course || !lessonIds.length || !days.length || !target) return;
    const input: CourseCalendarInput = { courseId: course.courseId, courseKind: course.courseKind, lessonIds, startDate: start,
      targetDate: target, dailyBudgetMinutes: budget, timeZone: zone, localTime: time, weekdays: days, moves };
    void run(async signal => {
      const result = await post<CourseCalendarPreview>('preview', input, signal);
      if (signal.aborted) return;
      if (result.input.courseId !== input.courseId || result.input.courseKind !== input.courseKind) throw Error('预览的课程已变化。');
      setPreview(result); setMoves(result.input.moves ?? []); setDirty(false);
    });
  }
  function adjust(lessonId: string, move?: Move) {
    setMoves(old => [...old.filter(item => item.lessonId !== lessonId), ...(move ? [move] : [])]);
    setDirty(true); setError('');
  }
  const dropDays = preview ? Array.from({ length: 90 }, (_, i) => after(preview.input.startDate, i))
    .filter(date => date && date <= preview.input.targetDate && preview.input.weekdays.includes(new Date(date + 'T12:00:00Z').getUTCDay() || 7)) : [];
  const moveBody = event && { eventId: event.id, expectedRevision: event.revision, localDate: moveDate, localTime: moveTime };
  function previewMove() {
    if (!moveBody) return;
    void run(async signal => {
      const result = await post<PersonalCalendarMovePreview>('move-preview', moveBody, signal);
      if (!signal.aborted) setChange(result);
    });
  }
  const validChange = change && change.eventId === event?.id && change.expectedRevision === event?.revision &&
    change.localDate === moveDate && change.localTime === moveTime ? change : undefined;
  const valid = Boolean(current && target && start >= current && target <= after(current,90) && time && days.length && lessonIds.length &&
    duration <= 90 && Number.isInteger(budget) && budget >= 10 && budget <= 180 && moves.every(move => move.localDate && move.localTime));
  return <section className="pc-planner" ref={section} aria-label="本人课程计划">
    <header>
      <button disabled={disabled} type="button" aria-expanded={mode === 'plan'} onClick={() => open(mode === 'plan' ? null : 'plan')}>安排课程</button>
      <button disabled={disabled || !events.length} type="button" aria-expanded={mode === 'move'} onClick={() => open(mode === 'move' ? null : 'move')}>调整已排课节</button>
      {mode && <button disabled={disabled} type="button" onClick={() => open(null)}>取消</button>}
    </header>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {pending && !busy && <div className="pc-warning">尚未收到明确回执，将核对原操作。
      <button type="button" onClick={() => save(pending)}>核对原请求</button></div>}
    {refreshDate && !busy && <div className="pc-warning">安排已保存，日历尚未刷新。
      <button type="button" onClick={() => void run(() => reload(refreshDate))}>刷新日历</button></div>}
    {mode === 'plan' && <fieldset disabled={disabled}>
      <legend>按课程安排学习时间</legend>
      {!data.courses.length ? <p>请先确认一门本人课程，再为课节安排学习时间。</p> : <>
        <label>选择课程<select value={course ? courseKey(course) : ''} onChange={e => {
          setCourseId(e.target.value); setSelection(null); setMoves([]); invalidate();
        }}>{data.courses.map(c => <option key={courseKey(c)} value={courseKey(c)}>{c.courseTitle}</option>)}</select></label>
        {course && <>
          {course.load && <dl className="pc-load" aria-label="整门课程学习量">
            <div><dt>随堂练习</dt><dd>{course.load.practiceQuestions} 题</dd></div>
            <div><dt>项目</dt><dd>{course.load.projects} 个</dd></div>
            <div><dt>独立核查</dt><dd>{course.load.checkQuestions} 题</dd></div>
          </dl>}
          <p>{course.courseKind === 'classroom' ? '课节时长为估算值。' : '课节时长采用建课时的单次学习时长。'}项目与独立核查另行安排。</p>
          <div className="pc-row">{lengths.map(([n, label]) => <button type="button" key={n} aria-pressed={duration === n}
            onClick={() => { setDuration(n); invalidate(); }}>{label}</button>)}</div>
          <div className="pc-grid">
            <label>自定义天数<input type="number" min="1" max="90" value={duration || ''} onChange={e => { setDuration(Number(e.target.value)); invalidate(); }}/></label>
            <label>开始日期<input type="date" min={current} max={after(current,90)} value={start} onChange={e => { setStart(e.target.value); invalidate(); }}/></label>
            <label>目标日期<input type="date" min={start} max={after(current,90)} value={target} onChange={e => {
              setDuration(Math.round((Date.parse(e.target.value) - Date.parse(start))/86400000) + 1 || 0); invalidate();
            }}/></label>
            <label>每天开始时间<input type="time" value={time} onChange={e => { setTime(e.target.value); invalidate(); }}/></label>
            <label>每日学习上限（分钟）<input type="number" min="10" max="180" value={budget || ''} onChange={e => { setBudget(Number(e.target.value)); invalidate(); }}/></label>
            <label>时区<input list="pc-zones" value={zone} onChange={e => { setZone(e.target.value); invalidate(); }}/></label>
            <datalist id="pc-zones">{timeZones.map(z => <option key={z} value={z}/>)}</datalist>
          </div>
          <fieldset><legend>每周学习日</legend><div className="pc-row">{weekdays.map((label,i) =>
            <label key={label}><input type="checkbox" checked={days.includes(i + 1)} onChange={e => {
              setDays(e.target.checked ? [...days,i + 1].sort() : days.filter(day => day !== i + 1)); invalidate();
            }}/>{label}</label>)}</div>
          </fieldset>
          <fieldset><legend>选择课节</legend>
            <div className="pc-row">
              <button type="button" onClick={() => { setSelection(null); setMoves([]); invalidate(); }}>全选可排课节</button>
              <button type="button" onClick={() => { setSelection([]); setMoves([]); invalidate(); }}>全部取消</button>
              <small>已选 {lessonIds.length} / {lessons.length} 节 · 每次最多 100 节</small>
            </div>
            {lessons.length < course.lessons.length && <p>已安排且尚未完成的课节不会重复排入。</p>}
            <div className="pc-lessons">{lessons.map(item => <label key={item.lessonId}>
              <input type="checkbox" checked={lessonIds.includes(item.lessonId)}
                disabled={lessonIds.length >= 100 && !lessonIds.includes(item.lessonId)} onChange={e => {
                  setSelection(e.target.checked ? [...lessonIds,item.lessonId] : lessonIds.filter(id => id !== item.lessonId));
                  setMoves(old => old.filter(move => move.lessonId !== item.lessonId)); invalidate();
                }}/>{item.title} · {item.minutes} 分钟{item.practiceQuestions != null && ' · ' + item.practiceQuestions + ' 道随堂题'}
            </label>)}</div>
          </fieldset>
          {!valid && <p className="pc-warning">请选择课节、学习日和有效时区。计划须在未来 90 天内，每日安排 10 至 180 分钟。</p>}
          <button className="pc-primary" type="button" disabled={!valid} onClick={plan}>预览安排</button>
          {preview && <section aria-label="排课预览">
            <h3>{preview.courseTitle} · 已排 {preview.entries.length} 节 · 待排 {preview.remaining.length} 节</h3>
            <p>按 {preview.input.timeZone} 排课。将下方课节拖到学习日，或展开课节输入日期和时间。</p>
            {preview.warnings.map((text,i) => <p className="pc-warning" key={i}>{text}</p>)}
            <div className="pc-dropdays" role="group" aria-label="拖放调整日期">
              {dropDays.map(date => {
                const load = preview.days.find(day => day.localDate === date);
                const day = new Date(date + 'T12:00:00Z').getUTCDay() || 7;
                return <div key={date} data-pc-day={date} data-over={over === date} data-full={load?.overBudget}
                  onDragOver={e => {
                    if (!drag.current || disabled) return;
                    e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOver(date);
                  }}
                  onDragLeave={() => setOver('')}
                  onDrop={e => {
                    e.preventDefault(); const move = drag.current;
                    drag.current = null; setOver('');
                    if (move && !disabled) adjust(move.lessonId, { ...move, localDate: date });
                  }}>
                  <strong>{date.slice(5)} · {weekdays[day - 1]}</strong>
                  <small>{load?.totalMinutes ?? 0} / {budget} 分钟</small>
                  {load && <small>已有 {load.occupiedMinutes} · 新增 {load.candidateMinutes}</small>}
                </div>;
              })}
            </div>
            {dirty && <p role="status" className="pc-warning">时间已修改。上方负荷为上次结果，请更新预览核对冲突。</p>}
            {preview.input.lessonIds.map(id => {
              const entry = preview.entries.find(item => item.lessonId === id);
              const lesson = entry ?? preview.remaining.find(item => item.lessonId === id);
              if (!lesson) return null;
              const manual = moves.find(item => item.lessonId === id);
              const move = manual ?? { lessonId: id, localDate: entry?.localDate ?? start, localTime: entry?.localTime ?? time };
              return <details key={id}>
                <summary draggable={!disabled} data-pc-lesson={id}
                  onDragStart={e => { drag.current = move; e.dataTransfer.setData('text/plain', lesson.title); e.dataTransfer.effectAllowed = 'move'; }}
                  onDragEnd={() => { drag.current = null; setOver(''); }}>
                  {lesson.title} · {manual ? '手动 ' + manual.localDate + ' ' + manual.localTime : entry ? entry.localDate + ' ' + entry.localTime : '待排'} · 修改时间
                </summary>
                <div className="pc-grid">
                  <label>课节日期<input type="date" value={move.localDate} min={start} max={target} onChange={e => adjust(id,{...move,localDate:e.target.value})}/></label>
                  <label>课节时间<input type="time" value={move.localTime} onChange={e => adjust(id,{...move,localTime:e.target.value})}/></label>
                  {manual && <button type="button" onClick={() => adjust(id)}>恢复自动安排</button>}
                </div>
              </details>;
            })}
            {dirty && <button type="button" disabled={!valid} onClick={plan}>更新预览</button>}
            <button type="button" className="pc-primary" disabled={dirty || !valid || !preview.canConfirm || !preview.entries.length}
              onClick={() => save({ action:'confirm', date:preview.entries[0].localDate,
                body:{ input:preview.input, fingerprint:preview.fingerprint, requestKey:crypto.randomUUID() } })}>确认排课</button>
          </section>}
        </>}
      </>}
    </fieldset>}
    {mode === 'move' && <fieldset disabled={disabled}>
      <legend>调整已安排的时间</legend>
      <label>选择待改期课节<select value={eventId} onChange={e => chooseEvent(e.target.value)}>
        {events.map(item => <option key={item.id} value={item.id}>{item.localDate} {item.localTime} · {item.title}</option>)}
      </select></label>
      {event && <>
        <p>{event.courseTitle} · {event.timeZone} · 原定 {event.localDate} {event.localTime}</p>
        <div className="pc-grid">
          <label>改期日期<input type="date" value={moveDate} min={original?.input.startDate} max={original?.input.targetDate}
            onChange={e => { setChange(undefined); setMoveDate(e.target.value); }}/></label>
          <label>改期时间<input type="time" value={moveTime} onChange={e => { setChange(undefined); setMoveTime(e.target.value); }}/></label>
        </div>
        <button type="button" disabled={!moveDate || !moveTime} onClick={previewMove}>预览改期</button>
        {validChange && <section aria-label="改期预览">
          <p>{event.title} → {moveDate} {moveTime} · {event.timeZone}</p>
          {validChange.warnings.map((warning,i) => <p key={i} className="pc-warning">{warning}</p>)}
          <button type="button" disabled={!validChange.canConfirm} className="pc-primary"
            onClick={() => save({ action:'move', date:moveDate, body:{ ...moveBody, fingerprint:validChange.fingerprint,
              requestKey:crypto.randomUUID() } })}>确认改期</button>
        </section>}
      </>}
    </fieldset>}
  </section>;
}
