'use client';

import * as React from 'react';
import Link from 'next/link';
import type { ClassroomCatalog, CourseCraftView, SourceCourseSummary, StudioActivity, StudioCourse, StudioSubject } from '@study-agent/contracts';
import { sharedRequest } from '../../lib/shared-resource';
import { taskRequest, taskErrorText } from '../../lib/model-task-feedback';
import { courseCraftHref } from '../../lib/course-craft-navigation';
import { workspaceHref } from '../../lib/workspace-navigation';
import { classroomVisits, sourceCourseBasis, sourceLessonHref } from './course-library-state';
import { ConversationHistory } from './conversation-history';
import './study-history.css';

type Entry = { id:string; title:string; detail:string; at:string; href:string; type:'课堂'|'练习与测评'|'建课'|'其他' };
const status: Record<CourseCraftView['status'],string> = {
  queued:'等待处理', researching:'查找资料中', questioning:'正在准备问题', awaiting_answers:'待回答',
  awaiting_blueprint:'待确认蓝图', lesson_ready:'可先学', building:'编写中', completed:'已生成', failed:'生成失败', cancelled:'已取消',
};
type Data = { key:string; sources:SourceCourseSummary[]; runs:CourseCraftView[]; issue?:string; loading?:boolean };

export function useStudyHistory(actor:string | undefined, studentId:string, subject:StudioSubject, view:string) {
  const key = JSON.stringify([actor,studentId,subject]);
  const [data,setData] = React.useState<Data>();
  const [epoch,retry] = React.useReducer(n=>n+1,0);
  React.useEffect(()=>{
    if (!actor) return;
    const refresh = () => retry();
    window.addEventListener('focus',refresh);
    window.addEventListener('pageshow',refresh);
    return ()=>{ window.removeEventListener('focus',refresh); window.removeEventListener('pageshow',refresh); };
  },[actor]);
  React.useEffect(()=>{
    if (!actor) return;
    const controller = new AbortController();
    const {signal} = controller;
    const query = new URLSearchParams(studentId ? {studentId,subject} : {});
    const scope = studentId ? query : new URLSearchParams({audience:'self'});
    const matches = (row:SourceCourseSummary|CourseCraftView) =>
      row.studentId === (studentId || null) && (!studentId || row.subject === subject);
    const sources = sharedRequest<SourceCourseSummary[]>('/learning/source-courses?' + query, {signal,maxAgeMs:0});
    const runs = view === 'history' ? taskRequest<CourseCraftView[]>('/learning/course-craft?' + scope,{signal}) : Promise.resolve([]);
    void Promise.allSettled([sources,runs]).then(([a,b])=>{
      if (signal.aborted) return;
      setData({key, sources:a.status==='fulfilled'?a.value.filter(matches):[],
        runs:b.status==='fulfilled'?b.value.filter(matches):[],
        issue:[a,b].flatMap((r,i)=>r.status==='rejected' ? [(i?'建课记录':'课程进度')+'暂时无法读取。'+taskErrorText(r.reason)] : []).join(' ')});
    });
    return ()=>controller.abort();
  },[actor,key,studentId,subject,view,epoch]);
  const visible:Data = actor && data?.key === key ? data : {key,sources:[],runs:[],loading:true};
  return {...visible,retry,epoch};
}

export function studyTimeline(classroom:ClassroomCatalog|null, courses:StudioCourse[], data:Data, activities:StudioActivity[]) {
  const entries: Entry[] = [];
  const lessons = new Map(classroom?.course.units.flatMap(u=>u.lectures.flatMap(l=>l.lessons.map(item=>[item.id,item] as const))));
  for (const row of classroomVisits(classroom)) {
    const lesson = lessons.get(row.lessonId);
    if (lesson && classroom) entries.push({id:'session-'+row.sessionId,at:row.updatedAt,type:'课堂',title:lesson.title,
      detail:classroom.course.title + (row.completed?' · 已读完':' · 学习中'),
      href:'/studio/classroom?'+new URLSearchParams({courseScope:'adult',lesson:row.lessonId,session:row.sessionId})});
  }
  for (const row of classroom?.progress ?? []) {
    const lesson = lessons.get(row.lessonId);
    if (!lesson || !row.answered) continue;
    entries.push({id:'practice-'+row.sessionId,at:row.updatedAt,type:'练习与测评',title:lesson.title,
      detail:'随堂练习已答 '+row.answered+' 题 · 最近课堂活动',
      href:'/studio/classroom?'+new URLSearchParams({courseScope:'adult',lesson:row.lessonId,session:row.sessionId,tab:'practice'})});
  }
  for (const course of data.sources) {
    if (course.adoptedVisit) {
      entries.push({id:'adopted-'+course.id,at:course.adoptedVisit.updatedAt,type:'课堂',title:course.adoptedVisit.title,
        detail:course.title+' · 已采用本节，整课待确认',href:sourceLessonHref(course,'last')});
      continue;
    }
    if (!course.lastStudied || !course.lastLessonId || course.status !== 'active') continue;
    entries.push({id:'source-'+course.id,at:course.lastStudied,type:'课堂',title:course.lastLessonTitle || course.title,
      detail:course.title+' · '+sourceCourseBasis(course), href:sourceLessonHref(course,'last')});
    const practice = course.lastPractice;
    if (practice) entries.push({id:'practice-'+practice.sessionId,at:practice.at,type:'练习与测评',title:practice.lessonTitle,
      detail:course.title+' · 随堂练习已答 '+practice.answered+' / '+practice.total+' 题',href:sourceLessonHref(course,'practice')});
  }
  for (const course of courses) {
    const progress = course.learningProgress;
    if (!progress?.updatedAt || !progress.lastLessonId) continue;
    const lesson = course.units.flatMap(unit=>unit.lessons).find(item=>item.id===progress.lastLessonId && item.kind==='learn');
    if (lesson && course.status!=='draft' && lesson.teaching?.teaching.reviewStatus==='approved')
      entries.push({id:'course-'+course.id,at:progress.updatedAt,type:'课堂',title:lesson.title,detail:course.title,
      href:'/studio/classroom?'+new URLSearchParams({studioCourseId:course.id,lesson:lesson.id,returnStudent:course.studentId,returnSubject:course.subject})});
  }
  for (const row of data.runs) entries.push({id:'craft-'+row.id,type:'建课',at:row.updatedAt,title:row.title || row.prompt,
    detail:status[row.status]+' · '+row.modelName,href:courseCraftHref(row.studentId,row.subject,row.id)});
  for (const item of activities) entries.push({...item,id:'activity-'+item.id,
    type:item.kind==='assessment'||item.kind==='review'?'练习与测评':'其他'});
  entries.sort((a,b)=>b.at.localeCompare(a.at));
  const latest = entries.find(row=>row.type==='课堂');
  return {entries,latest,recent: latest ? [latest,...entries.filter(row=>row!==latest).slice(0,3)] : entries.slice(0,4)};
}

const categories = ['全部','课堂','练习与测评','建课','对话','其他'] as const;
export function StudyHistory({studentId,subject,entries,data}:{studentId:string;subject:StudioSubject;entries:Entry[];data:ReturnType<typeof useStudyHistory>}) {
  const [query,setQuery] = React.useState('');
  const [filter,setFilter] = React.useState<typeof categories[number]>('全部');
  const context = studentId ? {studentId,subject} : {audience:'self' as const,subject};
  const shown = entries.filter(item=>(filter==='全部'||filter===item.type) &&
    [item.title,item.detail,item.type].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="sa-page">
    <div className="sa-page-head"><h1>学习历史</h1><Link className="workspace-button" href={workspaceHref('whiteboards',context)}>AI白板 →</Link></div>
    <div className="study-filters"><input type="search" aria-label="搜索学习历史" placeholder={filter==='对话'?'搜索问题或解释':'搜索标题、课程或状态'}
      maxLength={120} value={query} onChange={e=>setQuery(e.target.value)}/>
      <div role="group" aria-label="历史类型">{categories.map(type=><button type="button" key={type}
        aria-pressed={filter===type} onClick={()=>setFilter(type)}>{type}</button>)}</div>
    </div>
    {filter==='对话' ? <ConversationHistory studentId={studentId} subject={subject} query={query}/> : <>
      {data.loading && <p role="status">正在读取学习历史…</p>}
      {!data.loading && !data.issue && !shown.length && <div className="ws-empty">
        <h2>{query || filter!=='全部'?'没有匹配的学习记录':'还没有学习活动'}</h2>
        <p>已开始的课程会在这里保留最近一次课堂入口。助教消息可切到「对话」查找。</p>
        <Link href={workspaceHref('courses',context)}>查看我的课程 →</Link></div>}
      {shown.map(row=><Link className="sa-history" key={row.id} href={row.href}>
        <time dateTime={row.at}>{new Date(row.at).toLocaleString('zh-CN')}</time>
        <div><h2>{row.title}</h2><p>{row.type} · {row.detail}</p></div>
      </Link>)}
    </>}
  </section>;
}

export function LearningPaths({classroom,courses,data,open,create}:{
  classroom:ClassroomCatalog|null; courses:StudioCourse[]; data:ReturnType<typeof useStudyHistory>;
  open:(c:StudioCourse)=>void;create:()=>void;
}) {
  const sources = data.sources.filter(row=>row.status==='active'||row.status==='ready'||row.adoptedVisit).sort((a,b)=>
    (b.lastStudied??b.createdAt).localeCompare(a.lastStudied??a.createdAt));
  if (!sources.length && !courses.length && !classroom) {
    if (data.loading || data.issue) return null;
    return <div className="sa-empty"><h3>还没有课程</h3><button onClick={create}>生成第一门课程</button></div>;
  }
  return <div className="sa-cards study-paths">
    {sources.map(row=><Link key={row.id} href={sourceLessonHref(row,row.lastLessonId?'last':'next')}>
      <span>{sourceCourseBasis(row)}</span><h3>{row.title}</h3><p>{row.adoptedVisit?.title || row.lastLessonTitle || row.goal}</p>
      <small>{row.adoptedVisit?'继续已采用的课堂':row.status==='ready'?'待确认课程':row.viewed+' / '+row.lessonCount+' 节已读完'}</small>
    </Link>)}
    {courses.map(c=><button key={c.id} onClick={()=>open(c)}><span>{c.grade}年级</span>
      <h3>{c.title}</h3><p>{c.objective}</p><small>{c.units.length} 单元 · {c.focusAtomIds.length} 目标</small></button>)}
    {classroom && <Link href="/studio/classroom?courseScope=adult"><span>内置课程</span>
      <h3>{classroom.course.title}</h3><p>{classroom.course.description}</p><small>{classroom.course.units.length} 单元</small></Link>}
  </div>;
}
