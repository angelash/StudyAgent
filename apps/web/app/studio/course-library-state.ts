import type { ClassroomCatalog, StudioCourse, SourceCourseSummary } from '@study-agent/contracts';

/** Use the recorded origin, never a title match or the absence of a model name. */
export function sourceCourseCredit(origin: SourceCourseSummary['origin']) {
  if (origin === 'study-template') return { label: 'StudyAgent 自编课', practice: '自编练习' };
  if (origin === 'primary-library') return { label: '小学课程库导入', practice: '随堂练习' };
  if (origin === 'ai-topic') return { label: 'AI 主题课', practice: '生成练习' };
  return null;
}

export function sourceCourseBasis(course: SourceCourseSummary) {
  if (course.origin === 'ai-topic') return course.topicSource === 'topic' ? '仅按主题生成'
    : course.topicSource === 'search' ? '主题与检索摘要' : 'AI 主题生成';
  const kinds = course.materialKinds?.map(kind => kind === 'pdf' ? 'PDF' : '文字').join('、');
  return sourceCourseCredit(course.origin)?.label ?? (kinds ? kinds + '资料 · AI 编排' : '资料课程');
}

/** An archived course can reopen an existing session, but must never create a replacement. */
export function sourceLessonHref(course: SourceCourseSummary, mode: 'next'|'last'|'practice' = 'next') {
  if (course.adoptedVisit && course.status!=='active' && mode!=='practice') {
    const {lessonId,sessionId} = course.adoptedVisit;
    return '/studio/classroom?' + new URLSearchParams({sourceCourseId:course.id,lesson:lessonId,session:sessionId,
      ...(course.studentId?{returnStudent:course.studentId,returnSubject:course.subject??'math'}:{courseScope:'adult'})});
  }
  const practice = mode === 'practice' ? course.lastPractice : undefined;
  const last = mode === 'last' || course.status === 'archived';
  const lesson = mode === 'practice' ? practice?.lessonId : last ? course.lastLessonId : course.nextLessonId;
  const session = mode === 'practice' ? practice?.sessionId : last ? course.lastSessionId : course.nextSessionId ??
    (course.lastLessonId === lesson ? course.lastSessionId : null);
  const subject = course.subject ?? 'math';
  if (!lesson || course.status !== 'active' && !(course.status === 'archived' && session)) {
    return '/studio/source-courses?' + new URLSearchParams({course:course.id,
      ...(course.studentId ? {student:course.studentId, subject} : {courseScope:'adult'})});
  }
  return '/studio/classroom?' + new URLSearchParams({sourceCourseId:course.id, lesson, ...(session ? {session} : {}),
    ...(practice ? {tab:'practice'} : {}),
    ...(course.studentId ? {returnStudent:course.studentId, returnSubject:subject} : {courseScope:'adult'})});
}

export type CourseFilters = {
  query: string;
  grade: string;
  state: 'all' | 'new' | 'active' | 'complete';
  type: 'all' | 'adult' | 'primary';
  source: 'all' | 'authored' | 'curriculum' | 'material' | 'ai-topic';
  recent: 'all' | '7' | '30';
  sort: 'recent' | 'added' | 'title';
};
export const defaultCourseFilters: CourseFilters = { query: '', grade: 'all', state: 'all', type: 'all', source: 'all', recent: 'all', sort: 'recent' };
const keys: Record<keyof CourseFilters, string> = {
  query: 'courseQuery', grade: 'courseGrade', state: 'courseState', type: 'courseType', source: 'courseSource', recent: 'courseRecent', sort: 'courseSort'
};
export function readCourseFilters(search: string): CourseFilters {
  const p = new URLSearchParams(search);
  function value<K extends keyof CourseFilters>(key: K, options: readonly CourseFilters[K][]): CourseFilters[K] {
    const input = p.get(keys[key]) as CourseFilters[K];
    return options.includes(input) ? input : defaultCourseFilters[key];
  }
  return { query: (p.get(keys.query) ?? '').slice(0, 180), grade: value('grade',['all','unknown',...Array.from({length:12},(_,i) => String(i+1))]),
    state: value('state', ['all', 'new', 'active', 'complete']),
    type: value('type', ['all', 'adult', 'primary']), source: value('source', ['all', 'authored', 'curriculum','material','ai-topic']),
    recent: value('recent', ['all', '7', '30']), sort: value('sort', ['recent', 'added', 'title']) };
}
export function writeCourseFilters(params: URLSearchParams, filters: CourseFilters) {
  for (const key of Object.keys(keys) as Array<keyof CourseFilters>) {
    if (filters[key] === defaultCourseFilters[key]) params.delete(keys[key]);
    else params.set(keys[key], filters[key]);
  }
  return params;
}
export function copyCourseFilters(search: string, params: URLSearchParams) { return writeCourseFilters(params, readCourseFilters(search)); }
export function courseLibraryHref(search: string) {
  const source = new URLSearchParams(search), params = copyCourseFilters(search, new URLSearchParams({ view: 'courses' }));
  const student = source.get('returnStudent') || source.get('student') || source.get('studentId'), subject = source.get('returnSubject') || source.get('subject');
  if (!student && (source.get('courseScope') === 'adult' || source.get('audience') === 'independent')) params.set('courseScope', 'adult');
  if (student) params.set('student', student);
  if (subject && ['math', 'chinese', 'english', 'chemistry'].includes(subject)) params.set('subject', subject);
  return '/studio?' + params;
}

export type LibraryCourse = {
  id: string; title: string; type: 'adult' | 'primary'; source: Exclude<CourseFilters['source'], 'all'>;
  total: number; viewed: number; state: Exclude<CourseFilters['state'], 'all'>;
  lastStudied: string | null; added: string | null; searchText: string;
  course?: StudioCourse;
  grade?: number;
  sourceCourse?:SourceCourseSummary;
};
function latest(values: Array<string | null | undefined>) { return values.filter((v): v is string => Boolean(v)).sort().at(-1) ?? null; }
// A compatible older practice version can carry a completion credit even when the
// learner most recently opened the current version. Keep both sessions reachable.
export function classroomVisits(catalog:ClassroomCatalog|null) {
  const entries = [...(catalog?.readingProgress ?? []), ...(catalog?.progress ?? [])];
  return Array.from(new Map(entries.map(row=>[row.sessionId,row])).values())
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
}
export function templateSearchText(title: string, goal: string, grade?: number) {
  return [title, goal, '自编主题课程 数学', grade === 4 ? '四年级数学上册 4年级数学上册 四上数学' : ''].join(' ');
}
export function libraryCourses(courses: StudioCourse[], classroom: ClassroomCatalog | null,sourceCourses:SourceCourseSummary[]=[]): LibraryCourse[] {
  const rows: LibraryCourse[] = courses.map(course => {
    const lessons = course.units.flatMap(unit => unit.lessons).filter(lesson => lesson.kind === 'learn');
    const viewed = lessons.filter(lesson => course.learningProgress?.viewedLessonIds.includes(lesson.id)).length;
    const lastStudied = course.learningProgress?.updatedAt ?? null;
    return { id: course.id, grade: course.grade, title: course.title, type: 'primary', source: 'curriculum', total: lessons.length, viewed,
      state: lessons.length > 0 && viewed === lessons.length ? 'complete' : lastStudied ? 'active' : 'new',
      lastStudied, added: course.createdAt, searchText: [course.title, course.objective, course.textbookVersion, course.grade + '年级', course.subject].join(' '), course };
  });
  for (const course of sourceCourses.filter(course => course.status === 'active' || course.adoptedVisit)) {
    const template = course.origin === 'study-template';
    const topic = course.origin === 'ai-topic';
    const terms = template ? templateSearchText(course.title, course.goal, course.grade)
      : [course.title,course.goal,topic ? 'AI 主题课 AI主题课 AI 生成' : '资料',sourceCourseBasis(course)].join(' ');
    rows.push({ id:course.id, title:course.title, type:course.studentId?'primary':'adult', source:template?'authored':topic?'ai-topic':'material',
      grade:course.grade, total:course.lessonCount, viewed:course.viewed,
      state:course.adoptedVisit ? 'active' : course.lessonCount > 0 && course.viewed === course.lessonCount ? 'complete' : course.lastStudied ? 'active' : 'new',
      lastStudied:course.adoptedVisit?.updatedAt??course.lastStudied, added:course.createdAt, sourceCourse:course,
      searchText:[terms, ...(course.units ?? []).flatMap(unit=>[unit.title,unit.objective]), ...(course.lessonTitles ?? [])].join(' ') });
  }
  if (classroom) {
    const lessons = classroom.course.units.flatMap(unit => unit.lectures.flatMap(lecture => lecture.lessons));
    const completed = new Set((classroom.readingProgress ?? classroom.progress).filter(row => row.completed).map(row => row.lessonId));
    const viewed = lessons.filter(lesson => completed.has(lesson.id)).length;
    const lastStudied = latest(classroomVisits(classroom)
      .filter(row => lessons.some(lesson => lesson.id === row.lessonId)).map(row => row.updatedAt));
    rows.push({ id: classroom.course.id, title: classroom.course.title, type: 'adult', source: 'authored',
      total: lessons.length, viewed, state: lessons.length > 0 && viewed === lessons.length ? 'complete' : lastStudied ? 'active' : 'new',
      lastStudied, added: null, searchText: [classroom.course.title, classroom.course.description, '成人 社会学 自编'].join(' ') });
  }
  return rows;
}
export function filterLibraryCourses(rows: LibraryCourse[], filters: CourseFilters, now = Date.now()) {
  const query = filters.query.trim().toLocaleLowerCase();
  return rows.filter(row => (!query || row.searchText.toLocaleLowerCase().includes(query)) &&
    (filters.grade === 'all' || filters.grade === String(row.grade ?? 'unknown')) &&
    (filters.state === 'all' || filters.state === row.state) && (filters.type === 'all' || filters.type === row.type) &&
    (filters.source === 'all' || filters.source === row.source) && (filters.recent === 'all' ||
      Boolean(row.lastStudied && Date.parse(row.lastStudied) >= now - Number(filters.recent) * 86400000)))
    .sort((a, b) => filters.sort === 'title' ? a.title.localeCompare(b.title, 'zh-CN') :
      ((filters.sort === 'added' ? b.added : b.lastStudied) ?? '').localeCompare((filters.sort === 'added' ? a.added : a.lastStudied) ?? '') || a.title.localeCompare(b.title, 'zh-CN'));
}

export function independentCourseAction(rows: LibraryCourse[]) {
  return rows.filter(row => row.type === 'adult').sort((a,b) =>
    (b.lastStudied ?? '').localeCompare(a.lastStudied ?? '') || Number(!!a.sourceCourse) - Number(!!b.sourceCourse)
  )[0];
}
