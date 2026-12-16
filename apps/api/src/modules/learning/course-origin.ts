import type { SourceCourseSummary, SourceCourseUnit } from '@study-agent/contracts';
import type { SourceCourseRecord } from './source-course-content';

type Origin = Pick<SourceCourseRecord,'requests'|'subject'|'ownerUserId'|'studentId'|'craft'>;

/** Only a server-recorded import can establish grade. Text titles and the learner's current grade are not evidence. */
export function courseOrigin(course: Origin, first: Origin | null = course): Pick<SourceCourseSummary,'origin'|'grade'|'topicSource'> {
  if (!first || course.ownerUserId !== first.ownerUserId || course.studentId !== first.studentId || course.subject !== first.subject) return {};
  if (first.craft?.runId) {
    const kind = first.craft.sources?.[0]?.kind;
    return { origin:'ai-topic', ...(kind ? { topicSource:kind==='user_topic' ? 'topic' : 'search' } : {}) };
  }
  if (course.subject === 'math' && first.requests.some(row=>row.kind==='study-template-rounding-v1'))
    return { grade:4, origin:'study-template' as const };
  const imported = first.requests.find(request => request.kind === 'import-primary-library-v1');
  const match = imported && /^primary-library-v1:(chinese|math|english):([1-6]):(upper|lower):[1-9]\d*$/.exec(imported.key);
  if (!match || match[1] !== course.subject) return {};
  return { grade: Number(match[2]), origin: 'primary-library' as const };
}

/** The saved outline uses original zero-based indices. Never silently offset a unit after an edit. */
export function publishedCourseUnits(
  outline: { units?: SourceCourseUnit[]; lessons: { title: string }[] } | null | undefined,
  lessons: { title: string }[],
): SourceCourseUnit[] | undefined {
  if (!outline?.units?.length || !lessons.length) return;
  const planned = outline.units.flatMap(unit => unit.lessonIndices);
  if (planned.length !== outline.lessons.length || new Set(planned).size !== planned.length ||
      planned.some(i => !Number.isInteger(i) || i < 0 || i >= outline.lessons.length)) return;
  // Titles must be unique in both the validated outline and final course. A renamed or
  // newly inserted lesson without a matching original falls back to the course's flat list.
  const positions = new Map(lessons.map((lesson, index) => [lesson.title, index]));
  if (positions.size !== lessons.length || new Set(outline.lessons.map(item => item.title)).size !== outline.lessons.length) return;
  const units = outline.units.map(unit => ({
    title: unit.title, objective: unit.objective,
    lessonIndices: unit.lessonIndices.flatMap(index => {
      const current = positions.get(outline.lessons[index].title);
      return current === undefined ? [] : [current];
    })
  })).filter(unit => unit.lessonIndices.length);
  if (units.reduce((total, unit) => total + unit.lessonIndices.length, 0) === lessons.length) return units;
}

/** Read-only label. The frozen lesson and its fingerprint include the original generation notice. */
export function classroomMaterialNotice(course:Origin, first:Origin | null, revised:boolean) {
  const { origin, grade, topicSource } = courseOrigin(course,first);
  const version = revised ? '修订版，' : '';
  if (origin==='ai-topic') {
    const basis = topicSource==='topic' ? '仅按主题生成，未联网检索。'
      : topicSource==='search' ? '依据主题与检索摘要生成。' : '';
    return 'AI 主题课，' + version + basis + '内容仍待核查，练习表现不进入正式能力测量。';
  }
  if (origin==='primary-library')
    return `来源为小学课程库（${grade}年级）${version ? '的修订版' : ''}。请对照下方教材出处核查，课堂练习不计入正式能力测量。`;
  if (origin==='study-template')
    return 'StudyAgent 自编课，' + version + '练习提供课程内估计，尚待教师审阅。';
  return undefined;
}
