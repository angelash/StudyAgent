'use client';
import * as React from 'react';
import { classroomStepUnits, type ClassroomSessionView } from '@study-agent/contracts';
import { BoardStep } from './board-step';
import { ReplyBoard } from './reply-board';
import type { Moment } from './lesson-timeline';
import './lesson-replay.css';

function description(moment:Moment) {
  if (moment.kind==='line') return '第 '+(moment.frame.index+1)+' 步 · 第 '+(moment.frame.sentence+1)+' 句';
  return moment.message.role==='user'?'我的插问':'老师的回答';
}

export function LessonReplay({session,moments,pause}:{session:ClassroomSessionView;moments:Moment[];pause:()=>void}) {
  const dialog = React.useRef<HTMLDialogElement>(null), paper = React.useRef<HTMLDivElement>(null);
  const [position,setPosition] = React.useState<number|null>(null),[auto,setAuto]=React.useState(false);
  const last = moments.length-1;
  const index = Math.min(last,position??last);
  const moment = moments[index];
  const frame = moment?.frame;
  const message = moment?.kind==='message'?moment.message:undefined;
  const text = message?.content??frame?.text??'';
  const answer = message?.quickCheck?.answer;
  function seek(value:number) {setPosition(value);setAuto(false);}
  React.useEffect(()=>{
    if (!auto || position===null || !moment) return;
    if (index>=last) {setAuto(false);return;}
    const timer = window.setTimeout(()=>setPosition(index+1),Math.min(18000,Math.max(2000,text.length*165)));
    return ()=>window.clearTimeout(timer);
  },[auto,index,position,last,text,moment]);
  React.useLayoutEffect(()=>{
    if (position!==null) paper.current?.scrollTo({top:0});
  },[position]);
  if (!moment) return null;
  return <>
    <button type="button" className="cl-replay-trigger" aria-label="回放已讲内容" onClick={()=>{
      pause();seek(last);dialog.current?.showModal();
    }}>回放</button>
    <dialog className="cl-replay" ref={dialog} aria-label="课堂回放"
      onClose={()=>{setAuto(false);setPosition(null);}}>
      {position!==null && <>
        <header><div><strong>课堂回放</strong><small>仅回看已显示的讲解与问答，原断点保留。</small></div>
          <button type="button" onClick={()=>dialog.current?.close()}>回到原句</button></header>
        <div className="cl-replay-sheet" ref={paper}>
          <p className="cl-replay-location">{description(moment)}{message?.anchor?.playback?.kind==='audio' &&
            ' · 句内 '+(message.anchor.playback.elapsedMs/1000).toFixed(1)+' 秒'}</p>
          <p className="cl-replay-text">{text}</p>
          {message?.board ? <ReplyBoard message={message} print/> : frame &&
            <BoardStep key={frame.step.id} step={frame.step} sentence={frame.sentence} print replay
              units={classroomStepUnits(session,frame.step)}/>}
          {message?.quickCheck && <aside>
            <h3>{message.quickCheck.prompt}</h3>
            {answer ? <p>当时的选择　{message.quickCheck.options[answer.selectedIndex]}<br/>{answer.explanation}</p> : <p>尚未回答，回课堂后可以继续。</p>}
            {answer?.transfer && <p>举一反三　{answer.transfer.prompt}<br/>{answer.transfer.answer?.explanation}</p>}
          </aside>}
        </div>
        <footer><label>课堂时间线　{index+1} / {moments.length}
          <input type="range" min={0} max={last} value={index} aria-label="课堂时间线" aria-valuetext={description(moment)}
            onChange={e=>seek(Number(e.target.value))}/></label>
          <div><button disabled={!index} onClick={()=>seek(index-1)}>上一段</button>
            <button disabled={!last} onClick={()=>{if(index===last)setPosition(0);setAuto(!auto);}}>
              {auto?'暂停回放':index===last?'从头回放':'连续回放'}</button>
            <button disabled={index===last} onClick={()=>seek(index+1)}>下一段</button>
          </div>
        </footer>
      </>}
    </dialog>
  </>;
}
