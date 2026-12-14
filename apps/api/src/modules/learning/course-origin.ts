import type { SourceCourseRecord } from './source-course-content';

type Origin = Pick<SourceCourseRecord,'requests'|'subject'|'ownerUserId'|'studentId'>;

/** Only a server-recorded import can establish grade. Text titles and the learner's current grade are not evidence. */
export function courseOrigin(course: Origin, first: Origin | undefined = course) {
  if (!first || course.ownerUserId !== first.ownerUserId || course.studentId !== first.studentId || course.subject !== first.subject) return {};
  if (course.subject === 'math' && first.requests.some(row=>row.kind==='study-template-rounding-v1'))
    return { grade:4, origin:'study-template' as const };
  const imported = first.requests.find(request => request.kind === 'import-primary-library-v1');
  const match = imported && /^primary-library-v1:(chinese|math|english):([1-6]):(upper|lower):[1-9]\d*$/.exec(imported.key);
  if (!match || match[1] !== course.subject) return {};
  return { grade: Number(match[2]), origin: 'primary-library' as const };
}
