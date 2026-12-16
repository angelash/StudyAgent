'use client';
import * as React from 'react';
import type { PersonalCalendarEvent, PersonalCalendarView } from '@study-agent/contracts';
import { apiRequest } from '../../lib/api';
import type { SessionUser } from '../../lib/session-user';
import { CalendarBoard, calendarDate } from './calendar-board';
import { PersonalCalendar } from './personal-calendar';
import { WorkspaceDialog } from './workspace-dialog';
import './personal-calendar-view.css';

const base='/learning/studio/personal-calendar';
const noop=()=>{};
export function PersonalCalendarViewPanel({user,openPlanner}:{user:SessionUser;openPlanner:number}) {
  const [data,setData]=React.useState<PersonalCalendarView>();
  const [focusDay,setFocusDay]=React.useState<{date:string}>();
  const [current,setCurrent]=React.useState<PersonalCalendarEvent>();
  const [moveId,setMoveId]=React.useState<string>();
  const [error,setError]=React.useState(''), [busy,setBusy]=React.useState(false);
  const [loadError,setLoadError]=React.useState('');
  const controller=React.useRef<AbortController|null>(null);
  const key=React.useRef('');
  const headers=React.useMemo(()=>({'X-Study-Actor':user.id}),[user.id]);
  const refresh=React.useCallback(async(date?:string)=>{
    controller.current?.abort();
    const fetcher=controller.current=new AbortController();
    setLoadError('');
    try {
      const view=await apiRequest<PersonalCalendarView>(base,{headers,signal:fetcher.signal,cache:'no-store'});
      if(fetcher.signal.aborted)return;
      setData(view);
      if(date) {
        const event=view.events.find(item=>item.localDate===date&&item.status==='scheduled');
        setFocusDay({date:event?calendarDate(new Date(event.startsAt)):date});
      }
    } catch(reason) {
      if(!fetcher.signal.aborted)setLoadError('暂时无法核对日历。'+(reason as Error).message);
    }
  },[headers]);
  React.useEffect(()=>{void refresh();return ()=>controller.current?.abort();},[refresh]);
  async function changeStatus(event:PersonalCalendarEvent) {
    if(busy) return;
    setBusy(true);setError('');
    key.current ||= crypto.randomUUID();
    try {
      await apiRequest(base+'/status',{method:'POST',headers,body:JSON.stringify({
        eventId:event.id,expectedRevision:event.revision,status:event.status==='completed'?'scheduled':'completed',requestKey:key.current
      })});
      setCurrent(undefined);
      await refresh();
    } catch(reason) { setError((reason as Error).message);await refresh(); }
    finally {setBusy(false);}
  }
  async function download() {
    if(busy) return;
    setError('');setBusy(true);
    try {
      const file=await apiRequest<{filename:string;content:string}>(base+'/export',{headers,cache:'no-store'});
      const href=URL.createObjectURL(new Blob([file.content],{type:'text/calendar;charset=utf-8'}));
      const anchor=document.createElement('a');anchor.href=href;anchor.download=file.filename;anchor.click();
      setTimeout(()=>URL.revokeObjectURL(href),5000);
    } catch(reason){setError((reason as Error).message);}
    finally {setBusy(false);}
  }
  function open(event:PersonalCalendarEvent) {
    setCurrent(event);setError('');key.current='';
  }
  const consumeMove=React.useCallback(()=>setMoveId(undefined),[]);
  return <section className="sa-calendar-view ws-calendar-view">
    {loadError && <p role="alert">{loadError} <button type="button" onClick={()=>void refresh()}>重新读取</button></p>}
    {!data&&!loadError&&<p role="status">正在读取本人课程…</p>}
    {data && !loadError && <PersonalCalendar actorId={user.id} data={data} openPlanner={openPlanner} onChanged={refresh}
      moveEventId={moveId} onMoveOpened={consumeMove}/>}
    {error&&!current&&<p role="alert">{error}</p>}
    <div className="personal-calendar-controls">
      <span>本人课程与原卷复习按设备时区显示。排课和改期不会变更复测日期。</span>
      {!!data?.events.length&&<button type="button" disabled={busy} onClick={()=>void download()}>导出本人课程 ICS</button>}
    </div>
    <CalendarBoard user={user} studentId="" events={[]} plans={[]} canManage={false} onNew={noop} onSources={noop}
      onPlanner={noop} onExport={noop} onError={setError} onChanged={refresh} personal={{events:data?.events??[],onOpen:open,focusDay}}/>
    {current&&<WorkspaceDialog busy={busy} onClose={()=>{setCurrent(undefined);setError('');}}>
      <section className="ws-event-dialog personal-calendar-event" role="dialog" aria-modal="true" aria-label="本人课节安排">
        <header><h2>{current.title}</h2>
          <button aria-label="关闭课节安排" disabled={busy} onClick={()=>{setCurrent(undefined);setError('');}}>×</button>
        </header>
        <strong>{current.courseTitle}</strong>
        <p>{current.localDate} · {current.localTime} （{current.timeZone}）</p>
        {current.description&&<p>{current.description}</p>}
        <p>{current.status==='completed'?'已完成':'已排课'} · 记录日程完成情况，能力评估仍以实际作答为准。</p>
        {current.href?<a className="workspace-button" href={current.href}>打开本节课 →</a>:<p>课程版本已变化，请在课程库核对。</p>}
        {error&&<p role="alert">{error}</p>}
        <footer>
          {current.status==='scheduled'&&<button type="button" disabled={busy}
            onClick={()=>{setMoveId(current.id);setCurrent(undefined);setError('');}}>调整时间</button>}
          <button type="button" disabled={busy} onClick={()=>void changeStatus(current)}>
            {current.status==='completed'?'重新打开':'标记完成'}
          </button>
        </footer>
      </section>
    </WorkspaceDialog>}
  </section>;
}
