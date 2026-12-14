'use client';
import * as React from 'react';
import Link from 'next/link';
import type { SourceCourseEstimateSummary, Subject } from '@study-agent/contracts';
import { profileEvidence, type FormalProfile, type ScheduledReview } from '../../../lib/profile-evidence';
import { sharedRequest } from '../../../lib/shared-resource';
import { workspaceHref } from '../../../lib/workspace-navigation';

const subjects = { math: '数学', chinese: '语文', english: '英语', chemistry: '化学' };
const status = { unknown: '未测', insufficient: '证据不足', learning: '学习中', fragile: '需巩固', secure: '稳固' };
type Props = { studentId: string; subject: Subject; expanded: boolean };

export function LearnerCourseEstimates({ studentId, subject, expanded }: Props) {
  const [open, setOpen] = React.useState(expanded);
  const [selected, setSelected] = React.useState(subject);
  return <details className="profile-evidence" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{subjects[selected]} · 课程估计、正式测量与复测计划</summary>
    {open && <>
      <label>记录学科 <select value={selected} onChange={event => setSelected(event.target.value as Subject)}>
        {Object.entries(subjects).map(([value,name]) => <option key={value} value={value}>{name}</option>)}
      </select></label>
      <EvidenceColumns key={selected} studentId={studentId} subject={selected} />
    </>}
  </details>;
}

function EvidenceColumns({ studentId, subject }: Omit<Props,'expanded'>) {
  const [value, setValue] = React.useState<ReturnType<typeof profileEvidence>>();
  const [error, setError] = React.useState(false);
  const [retry, refresh] = React.useReducer(n => n + 1, 0);
  React.useEffect(() => {
    const controller = new AbortController();
    const scope = { studentId, subject }, options = { signal: controller.signal, scope, maxAgeMs: 0 };
    const base = '/diagnostics/students/' + encodeURIComponent(studentId);
    setValue(undefined); setError(false);
    Promise.all([
      sharedRequest<SourceCourseEstimateSummary[]>('/learning/source-courses/estimates?' + new URLSearchParams(scope), options),
      sharedRequest<FormalProfile>(base + '/profile?subject=' + subject, options),
      sharedRequest<ScheduledReview[]>(base + '/reviews?subject=' + subject, options)
    ]).then(([courses, profile, reviews]) => {
      if (!controller.signal.aborted) setValue(profileEvidence(scope, courses, profile, reviews));
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    function restore() { if (document.visibilityState === 'visible') refresh(); }
    document.addEventListener('visibilitychange', restore);
    return () => { controller.abort(); document.removeEventListener('visibilitychange', restore); };
  }, [studentId, subject, retry]);
  if (error) return <p role="alert">无法读取这份学习记录。<button className="workspace-button" onClick={refresh}>重新核对</button></p>;
  if (!value) return <p role="status">正在读取{subjects[subject]}学习记录…</p>;
  const { courses, measured, scheduled, completed, ready } = value;
  const context = { studentId, subject };
  return <div className="profile-evidence-columns">
    <section className="workspace-estimates" aria-label="课程目标（估计）">
      <h3>课程目标（估计）</h3>
      <p className="workspace-estimates-note">按各门资料课的随堂题首次作答估计。课前短测和独立核查分别保留。</p>
      {!courses.length ? <p>暂无已开始的资料课。<Link href={workspaceHref('courses', context)}>查看课程</Link></p> :
        <ul>{courses.map(row => <li key={row.courseId}>
          <Link href={'/studio/source-courses?' + new URLSearchParams({ ...context, course: row.courseId })}>{row.title}</Link>
          <span>{row.objectives} 个目标 · 估计已达成 {row.likelyMet} · 估计需巩固 {row.needsPractice} · 证据不足 {row.insufficient} · 未作答 {row.notAttempted}</span>
        </li>)}</ul>}
    </section>
    <section className="workspace-estimates" aria-label="正式测量">
      <h3>正式测量</h3>
      <p className="workspace-estimates-note">已审核知识点的累计证据，单独计算。资料课估计不计入。</p>
      {measured.length ? <>
        <p>{measured.length} 个知识点有评分记录。下方列出最近测量的 {Math.min(3, measured.length)} 个。</p>
        <ul>{measured.slice(0,3).map(row => <li key={row.atomId}>{row.atomName}
          <span>{status[row.status]} · {row.independentFamilies} 个独立题族</span></li>)}</ul>
        <Link href={workspaceHref('reports', context)}>查看本学科报告</Link>
      </> : <p>暂无正式测量证据。<Link href={workspaceHref('assessment', context)}>确认范围并诊断</Link></p>}
    </section>
    <section className="workspace-estimates" aria-label="复测计划">
      <h3>复测计划</h3>
      <p className="workspace-estimates-note">只显示生效计划的实际安排，完成一次核查不能证明长期保持。</p>
      {!scheduled.length && !completed ? <p>尚未安排复测。<Link href={workspaceHref('reports', context)}>从报告查看指导计划</Link></p> : <>
        <p>已完成 {completed} · 到期可开始 {ready} · 待完成 {scheduled.length}</p>
        <ul>{scheduled.slice(0,3).map(row => <li key={row.id}>{row.atomName}
          <span>{new Date(row.dueAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} ·
            {row.status === 'in_progress' ? '进行中' : !row.due ? '等待到期' : row.retentionReadiness?.canStart === false ? '需核对间隔' : '已到期'}</span>
        </li>)}</ul>
        <Link href={workspaceHref('tasks', context)}>查看复测任务</Link>
      </>}
    </section>
  </div>;
}
