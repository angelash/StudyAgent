'use client';
import * as React from 'react';
import type { DiagnosticBlueprintView, StudioCourse, StudioUnit } from '@study-agent/contracts';
import { apiRequest } from '../../lib/api';
import { sharedRequest } from '../../lib/shared-resource';
import { CourseAssessmentLink, useCourseAssessment } from './course-assessment';
import './course-assessments.css';

/**
 * 232 §6: textbook courses follow the chemistry checkpoint order for each unit, on formal evidence. The baseline
 * covers the unit's own targets before teaching; the independent check opens after that baseline is complete.
 * Both open the existing assessment preview, so coverage gaps, exposure rules and scoring stay with the assessment engine.
 */
type SessionRow = { id: string; intent: string; status: 'in_progress' | 'paused' | 'completed' | 'aborted'; startedAt: string; coverage?: Array<{ atomId: string }> };
const statusNames: Record<SessionRow['status'] | 'not_started', string> = { not_started: '未开始', in_progress: '正在作答', paused: '已暂停', completed: '已完成', aborted: '已结束' };
// Like the chemistry unit checks, the independent check uses the verification intent, which only selects items the learner has not seen.
const checks = {
  baseline: { intent: 'baseline', title: '本单元课前摸底', action: '准备本单元摸底', note: '讲之前先做，结果决定从哪里讲起。' },
  unit: { intent: 'verification', title: '本单元独立核查', action: '准备本单元核查', note: '讲完后用没做过的新题核对，题量不够时预览里会列出缺口。' },
} as const;

export function unitTargetAtomIds(unit: StudioUnit) {
  const learn = unit.lessons.filter(lesson => lesson.kind === 'learn');
  return [...new Set(learn.flatMap(lesson => lesson.targetAtomIds ?? (lesson.atomId ? [lesson.atomId] : [])))];
}

export function CourseUnitCheck({ course, unit, kind }: { course: StudioCourse; unit: StudioUnit; kind: keyof typeof checks }) {
  const check = checks[kind], targets = unitTargetAtomIds(unit), context = { studentId: course.studentId, subject: course.subject };
  const assessment = useCourseAssessment();
  const assessmentRevision = assessment?.revision;
  const [sessions, setSessions] = React.useState<SessionRow[] | null>(null), [error, setError] = React.useState(''), [busy, setBusy] = React.useState(false);
  // One preview per click sequence: a lost response is replayed with the same key instead of creating another blueprint.
  const requestKey = React.useRef('');
  React.useEffect(() => {
    const controller = new AbortController(); setSessions(null); setError('');
    sharedRequest<SessionRow[]>('/diagnostics/sessions?' + new URLSearchParams({ studentId: course.studentId, subject: course.subject }), { signal: controller.signal })
      .then(rows => { if (!controller.signal.aborted) setSessions(rows); })
      .catch(caught => { if (!controller.signal.aborted) setError((caught as Error).message); });
    return () => controller.abort();
  }, [course.studentId, course.subject, assessmentRevision]);
  if (!targets.length) return null;
  const covers = (row: SessionRow) => (row.coverage ?? []).some(item => targets.includes(item.atomId));
  const latest = sessions?.filter(row => row.intent === check.intent && covers(row)).sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  const baselineDone = Boolean(sessions?.some(row => row.intent === 'baseline' && row.status === 'completed' && covers(row)));
  const waiting = kind === 'unit' && !baselineDone;
  async function prepare() {
    if (busy || waiting) return;
    setBusy(true); setError('');
    try {
      requestKey.current ||= crypto.randomUUID();
      const view = await apiRequest<DiagnosticBlueprintView>('/diagnostics/blueprints', { method: 'POST', body: JSON.stringify({
        ...context, intent: check.intent, targetAtomIds: targets, maxItems: Math.min(30, Math.max(4, targets.length * 2)), includePrerequisites: false,
        requestKey: requestKey.current }) });
      requestKey.current = '';
      if (assessment) assessment.open({ blueprint: view.id });
      else window.location.assign('/studio/assessment?' + new URLSearchParams({ ...context, blueprint: view.id }));
    } catch (caught) { setError((caught as Error).message); }
    finally { setBusy(false); }
  }
  let action: React.ReactNode;
  if (!sessions) action = !error && <p role="status">正在读取本单元记录…</p>;
  else if (latest && latest.status !== 'aborted') {
    const completed = latest.status === 'completed';
    const href = (completed ? '/studio/reports?' : '/studio/assessment?') + new URLSearchParams({ ...context, session: latest.id });
    action = <CourseAssessmentLink className="cl-course-action" href={href} target={{ session: latest.id }}>
      {completed ? '查看报告' : '继续作答'}
    </CourseAssessmentLink>;
  } else action = <button className="cl-course-action" disabled={busy || waiting} onClick={() => void prepare()}>{busy ? '正在准备…' : check.action}</button>;
  return <article className="cl-course-check" aria-label={check.title} data-unit-check={kind}>
    <div><small>{statusNames[latest?.status ?? 'not_started']}</small><h3>{check.title}</h3><p>{targets.length} 个目标 · {check.note}</p></div>
    {action}
    {sessions && waiting && <p className="cl-check-reason">先完成本单元课前摸底</p>}
    {error && <p role="alert">{error}</p>}
  </article>;
}
