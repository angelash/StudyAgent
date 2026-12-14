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

/** Read-only label. The frozen lesson and its fingerprint include the original generation notice. */
export function classroomMaterialNotice(course:Origin, first:Origin | null, revised:boolean) {
  const { origin, grade } = first ? courseOrigin(course,first) : {};
  const version = revised ? '修订版，' : '';
  if (origin==='primary-library')
    return `来源为小学课程库（${grade}年级）${version ? '的修订版' : ''}。请对照下方教材出处核查，课堂练习不计入正式能力测量。`;
  if (origin==='study-template')
    return 'StudyAgent 自编课，' + version + '练习提供课程内估计，尚待教师审阅。';
  return undefined;
}
