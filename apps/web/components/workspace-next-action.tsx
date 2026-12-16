'use client';
import * as React from 'react';
import Link from 'next/link';
import type { ClassroomCatalog, LearningHome } from '@study-agent/contracts';
import { apiRequest } from '../lib/api';
import type { LearningContext } from '../lib/learning-context';
import { workspaceHref } from '../lib/workspace-navigation';
import { subjectNames } from '../lib/learning';

function actionHref(action: LearningHome['primary']) {
  if (!action) return '';
  const url = new URL(action.href, 'https://workspace.invalid');
  if (url.pathname === '/student/today') url.pathname = '/studio/tasks';
  if (url.pathname === '/student/assessment') url.pathname = url.searchParams.get('view') === 'plan' ? '/studio/tasks' : action.kind === 'report' ? '/studio/reports' : '/studio/assessment';
  return url.pathname + url.search + url.hash;
}

export function WorkspaceNextAction({ actorId, context, classroom }: { actorId: string; context: LearningContext; classroom: ClassroomCatalog | null }) {
  const [home, setHome] = React.useState<LearningHome | null>(null), [error, setError] = React.useState(''), [retry, setRetry] = React.useState(0);
  const generation = React.useRef(0);
  React.useEffect(() => {
    const version = ++generation.current, controller = new AbortController();setHome(null);setError('');
    if (!context.studentId || context.audience === 'self') return () => controller.abort();
    apiRequest<LearningHome>('/learning/home?' + new URLSearchParams({studentId:context.studentId,subject:context.subject}),{signal:controller.signal})
      .then(value=>{if(version===generation.current&&!controller.signal.aborted&&value.actor.id===actorId&&value.selected?.id===context.studentId&&value.subject===context.subject)setHome(value);})
      .catch(caught=>{if(version===generation.current&&!controller.signal.aborted)setError((caught as Error).message);});
    return()=>controller.abort();
  },[actorId,context.studentId,context.subject,context.audience,retry]);
  const selected=home?.actor.id===actorId&&home.selected?.id===context.studentId&&home.subject===context.subject?home:null;
  const independent=context.audience==='self';
  const latest = independent ? [...(classroom?.progress ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] : undefined;
  const lesson = latest && classroom?.course.units.flatMap(unit => unit.lectures)
    .flatMap(lecture => lecture.lessons).find(item => item.id === latest.lessonId);
  if(error)return <section className="workspace-home-next" aria-label="下一步学习"><div role="alert"><p>{error}</p><button className="workspace-button" onClick={()=>setRetry(value=>value+1)}>重新读取学习安排</button></div></section>;
  if(!independent&&!selected)return <section className="workspace-home-next" aria-label="下一步学习"><p role="status">正在取回当前学习安排…</p></section>;
  const action = independent ? undefined : selected?.primary;
  const target = action ? actionHref(action)
    : latest ? '/studio/classroom?' + new URLSearchParams({ lesson: latest.lessonId, session: latest.sessionId, courseScope: 'adult' })
    : workspaceHref('courses', context);
  return <>{selected?.selected && <div className="workspace-home-context"><strong>{selected.selected.nickname}的{subjectNames[selected.subject]}</strong><span>{selected.scope.summary}</span><Link href={workspaceHref('assessment',context)}>查看学习范围</Link></div>}
    <section className="workspace-home-next" aria-label="下一步学习"><div>
      <h2>{action?.title ?? (latest ? lesson ? '继续学习《' + lesson.title + '》' : '继续上次学习' : '从一门课程开始')}</h2>
      {action?.reason && <p>{action.reason}</p>}
      {action?.saved && <span>{action.saved}</span>}
      {independent && !latest && <span>独立课程无需创建孩子档案</span>}</div>
      <Link className="workspace-button" href={target}>{action?.label ?? (latest ? '继续原课堂' : '浏览课程')}</Link></section>
    {selected?.companion && <section className="workspace-home-next" aria-label="陪伴建议">
      <div><small>陪伴建议</small><h2>{selected.companion.atomName}</h2><p>{selected.companion.observation}</p>
        <p>一起问问「{selected.companion.prompt}」</p></div>
      <Link className="workspace-button" href={selected.companion.href}>回看原作答</Link>
    </section>}
    {selected && (selected.secondary.length > 0 || selected.memory) && <details className="workspace-home-options"><summary>其他安排与依据</summary>{selected.secondary.map(item=><Link key={item.id} href={actionHref(item)}>{item.title} →</Link>)}{selected.memory?.facts.map(fact=><p key={fact.id}>{fact.text} · {fact.provenance}</p>)}<p>{selected.notice}</p></details>}
  </>;
}
