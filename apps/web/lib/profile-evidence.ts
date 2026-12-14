import type { MasteryEstimate, ReviewTask, SourceCourseEstimateSummary, Subject } from '@study-agent/contracts';

type Context = { studentId: string; subject: Subject };
export type FormalProfile = Context & { estimates: MasteryEstimate[] };
export type ScheduledReview = ReviewTask & { atomName: string; due: boolean };

export function profileEvidence(context: Context, estimates: SourceCourseEstimateSummary[], formal: FormalProfile, reviews: ScheduledReview[]) {
  const matches = (row: { studentId: string | null; subject: string | null }) =>
    row.studentId === context.studentId && row.subject === context.subject;
  if (!matches(formal)) throw Error('学习档案或学科已变化，请重新读取。');
  const measured = formal.estimates.filter(row => row.scoredCount > 0 && row.status !== 'unknown')
    .sort((a,b) => (b.lastMeasuredAt ?? '').localeCompare(a.lastMeasuredAt ?? ''));
  const tasks = reviews.filter(matches);
  const scheduled = tasks.filter(row => row.status !== 'completed').sort((a,b) =>
    Number(b.status === 'in_progress') - Number(a.status === 'in_progress') || a.dueAt.localeCompare(b.dueAt));
  return { courses: estimates.filter(matches), measured, scheduled, completed: tasks.length - scheduled.length,
    ready: scheduled.filter(row => row.status === 'pending' && row.due && row.retentionReadiness?.canStart !== false).length };
}
