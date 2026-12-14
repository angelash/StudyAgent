'use client';
import * as React from 'react';
import Link from 'next/link';
import { unitTargetAtomIds, type DiagnosticSession, type ReviewTask, type StudioCourse } from '@study-agent/contracts';
import { sharedRequest } from '../../lib/shared-resource';
import { workspaceHref } from '../../lib/workspace-navigation';
import { CourseAssessmentLink, useCourseAssessment } from './course-assessment';

type SessionRow = Pick<DiagnosticSession, 'id' | 'intent' | 'status' | 'startedAt' | 'completedAt' | 'coverage' | 'courseOrigin' | 'teachingOrigin' | 'scopeSnapshot'> & {
  answeredCount?: number; totalCount?: number; courseTargetsCovered?: boolean; blueprint?: { verification?: unknown } | null;
};
// Overlap alone is only a related record. Chemistry checkpoints and teaching packets
// have their own pre-existing identities and do not use the unit assessment origin.
function belongsToCourse(course: StudioCourse, row: SessionRow) {
  const origin = row.courseOrigin, teaching = row.teachingOrigin;
  if (origin) {
    const unit = course.units.find(item => item.id === origin.unitId);
    if (!unit || origin.courseId !== course.id || origin.courseRevision !== (course.contentRevision ?? 0) ||
        origin.courseFingerprint !== course.fingerprint || !row.courseTargetsCovered) return false;
    const targets = unitTargetAtomIds(unit);
    return targets.length > 0 && targets.length === origin.targetVersions?.length &&
      targets.every(id => origin.targetVersions.some(item => item.atomId === id));
  }
  if (teaching) return teaching.courseId === course.id && course.units.some(unit => unit.lessons.some(lesson =>
    lesson.id === teaching.lessonId && lesson.textbookTeaching?.packageId === teaching.packageId &&
    lesson.textbookTeaching.contentVersion === teaching.contentVersion && lesson.textbookTeaching.fingerprint === teaching.fingerprint));
  return course.subject === 'chemistry' && Boolean(course.curriculumVersion) &&
    row.scopeSnapshot?.id.startsWith(`chemistry-check:${course.studentId}:${course.curriculumVersion}:`);
}
const intentNames: Record<string, string> = { baseline: '摸底', unit: '单元核查', phase: '阶段核查', micro: '小测', verification: '原因核对', retest: '复测' };
// Unit checks (chemistry and textbook courses) also use the verification intent; only a cause check carries a verification plan.
const intentName = (row: SessionRow) => row.intent === 'verification' && !row.blueprint?.verification ? '独立核查' : intentNames[row.intent] ?? row.intent;
const statusNames: Record<SessionRow['status'], string> = { in_progress: '作答中', paused: '已暂停', completed: '已完成', aborted: '已结束' };
const reviewNames: Record<ReviewTask['status'], string> = { pending: '待复测', in_progress: '复测中', completed: '已复测' };

function useCourseRecords(course: StudioCourse) {
  const assessmentRevision = useCourseAssessment()?.revision;
  const [sessions, setSessions] = React.useState<SessionRow[] | null>(null), [reviews, setReviews] = React.useState<ReviewTask[] | null>(null);
  const [error, setError] = React.useState('');
  React.useEffect(() => {
    const controller = new AbortController(), focus = new Set(course.focusAtomIds);
    setSessions(null); setReviews(null); setError('');
    const query = new URLSearchParams({ studentId: course.studentId, subject: course.subject });
    Promise.all([
      sharedRequest<SessionRow[]>('/diagnostics/sessions?' + query, { signal: controller.signal }),
      sharedRequest<ReviewTask[]>('/diagnostics/students/' + encodeURIComponent(course.studentId) + '/reviews?subject=' + course.subject, { signal: controller.signal }),
    ]).then(([sessionRows, reviewRows]) => {
      if (controller.signal.aborted) return;
      setSessions(sessionRows.filter(row => {
        if (row.courseOrigin) return row.courseOrigin.courseId === course.id;
        if (row.teachingOrigin) return row.teachingOrigin.courseId === course.id;
        return row.coverage?.some(item => item.role === 'target' && item.selected > 0 && focus.has(item.atomId));
      }));
      setReviews(reviewRows.filter(row => focus.has(row.atomId)));
    }).catch(caught => { if (!controller.signal.aborted) setError((caught as Error).message); });
    return () => controller.abort();
  }, [course.id, course.studentId, course.subject, course.contentRevision, course.fingerprint, course.focusAtomIds.join(','), assessmentRevision]);
  return { sessions, reviews, error };
}

function sessionHref(course: StudioCourse, row: SessionRow) {
  const params = new URLSearchParams({ studentId: course.studentId, subject: course.subject, session: row.id });
  return (row.status === 'completed' || row.status === 'aborted' ? '/studio/reports?' : '/studio/assessment?') + params;
}

function SessionList({ course, rows }: { course: StudioCourse; rows: SessionRow[] }) {
  if (!rows.length) return <p className="cl-loop-empty">这门课还没有相关的评测记录。</p>;
  return <ol className="cl-loop-records">{rows.slice(0, 8).map(row => <li key={row.id}>
    <span>{intentName(row)}</span><b>{statusNames[row.status]}</b>
    <small>{new Date(row.completedAt ?? row.startedAt).toLocaleDateString('zh-CN')}{row.totalCount ? ` · ${row.answeredCount ?? 0}/${row.totalCount} 题` : ''}</small>
    <CourseAssessmentLink target={{ session: row.id }} href={sessionHref(course, row)}>
      {row.status === 'completed' || row.status === 'aborted' ? '查看报告' : '继续作答'} →
    </CourseAssessmentLink>
  </li>)}</ol>;
}

function CourseHistory({ course, rows, baseline }: { course: StudioCourse; rows: SessionRow[]; baseline: boolean }) {
  const own: SessionRow[] = [], related: SessionRow[] = [];
  for (const row of rows) {
    if ((row.intent === 'baseline') !== baseline) continue;
    (belongsToCourse(course, row) ? own : related).push(row);
  }
  return <>
    <section className="cl-loop-section" aria-label={baseline ? '本课摸底记录' : '本课核查与复测记录'}>
      <h3>{baseline ? '本课摸底记录' : '核查与复测记录'}</h3>
      <SessionList course={course} rows={own} />
    </section>
    {related.length > 0 && <section className="cl-loop-section" aria-label="相关学习记录">
      <h3>相关学习记录</h3>
      <p>这些记录未确认覆盖本版课程的全部对应目标，不计入单元完成情况。</p>
      <SessionList course={course} rows={related} />
    </section>}
  </>;
}

export function CourseBaselineRecords({ course }: { course: StudioCourse }) {
  const { sessions, error } = useCourseRecords(course);
  if (error) return <p className="cl-loop-empty" role="alert">评测记录暂时无法读取：{error}</p>;
  if (!sessions) return <p className="cl-loop-empty" role="status">正在读取本课评测记录…</p>;
  return <CourseHistory course={course} rows={sessions} baseline />;
}

export function CourseVerificationRecords({ course }: { course: StudioCourse }) {
  const { sessions, reviews, error } = useCourseRecords(course);
  if (error) return <p className="cl-loop-empty" role="alert">验证记录暂时无法读取：{error}</p>;
  if (!sessions || !reviews) return <p className="cl-loop-empty" role="status">正在读取本课验证记录…</p>;
  const now = Date.now(), upcoming = reviews.filter(row => row.status !== 'completed').sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  return <>
    <section className="cl-loop-section" aria-label="相关复测安排"><h3>相关复测安排</h3>
      {!upcoming.length ? <p className="cl-loop-empty">目前没有待做的复测。制定指导计划后，会按 1、3、7、14 天安排。</p> :
        <ol className="cl-loop-records">{upcoming.slice(0, 8).map(row => <li key={row.id}>
          <span>{row.intervalDays} 天复测</span><b>{Date.parse(row.dueAt) <= now ? '已到期' : reviewNames[row.status]}</b>
          <small>{new Date(row.dueAt).toLocaleDateString('zh-CN')}</small>
          <ReviewEntry course={course} row={row} now={now} />
        </li>)}</ol>}
    </section>
    <CourseHistory course={course} rows={sessions} baseline={false} />
  </>;
}

function ReviewEntry({ course, row, now }: { course: StudioCourse; row: ReviewTask; now: number }) {
  const context = { studentId: course.studentId, subject: course.subject };
  if (row.sessionId) return <CourseAssessmentLink target={{ session: row.sessionId }}
    href={'/studio/assessment?' + new URLSearchParams({ ...context, session: row.sessionId })}>继续复测 →</CourseAssessmentLink>;
  const href = workspaceHref('tasks', context);
  const canStart = row.retentionReadiness?.canStart ?? Date.parse(row.earliestDueAt ?? row.dueAt) <= now;
  return canStart ? <CourseAssessmentLink target={{ review: row.id }} href={href}>去复测 →</CourseAssessmentLink>
    : <Link href={href}>查看安排 →</Link>;
}
