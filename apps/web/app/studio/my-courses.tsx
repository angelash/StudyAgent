'use client';
import * as React from 'react';
import Link from 'next/link';
import type { ClassroomCatalog, StudioCourse, StudioSubject,SourceCourseSummary } from '@study-agent/contracts';
import {sharedRequest} from '../../lib/shared-resource';
import { workspaceHref } from '../../lib/workspace-navigation';
import { CourseCover } from './classroom/diagram';
import { StudyTemplates } from './course-templates';
import { classroomVisits, defaultCourseFilters, filterLibraryCourses, independentCourseAction, libraryCourses, readCourseFilters,
  sourceCourseBasis, sourceLessonHref, writeCourseFilters, type CourseFilters, type LibraryCourse } from './course-library-state';
import './classroom/classroom.css';
import './course-library.css';

export function MyCourses({ courses, classroom, studentId, subject, programmingHref, onOpen, onCreate, onAdd, canAddTemplate }: {
  courses: StudioCourse[]; classroom: ClassroomCatalog | null; studentId: string; subject: StudioSubject;
  canAddTemplate: boolean;
  programmingHref: string; onOpen: (course: StudioCourse) => void; onCreate: () => void; onAdd: (trigger: HTMLElement) => void;
}) {
  const [filters, setFilters] = React.useState<CourseFilters>(defaultCourseFilters), [weekOffset, setWeekOffset] = React.useState(0);
  const[sourceCourses,setSourceCourses]=React.useState<SourceCourseSummary[]>([]);
  const[sourceError,setSourceError]=React.useState(''),[sourceRefresh,setSourceRefresh]=React.useState(0);
  const [readingSources, setReadingSources] = React.useState(true);
  const newCourseFocus = React.useRef<string | null>(null);
  const optionsId = React.useId();
  const [expandedFor,setExpandedFor] = React.useState('');
  const [templateListed, setTemplateListed] = React.useState(false);
  const [added, setAdded] = React.useState('');
  function templateAdded(course: SourceCourseSummary, focus: boolean) {
    setSourceCourses(previous => [course, ...previous.filter(row => row.id !== course.id)]);
    newCourseFocus.current = focus ? course.id : null;
    setAdded(course.title);
  }
  React.useEffect(() => {
    const controller = new AbortController();
    setReadingSources(true); setSourceCourses([]); setSourceError('');
    const query = new URLSearchParams(studentId ? { studentId, subject } : {});
    void sharedRequest<SourceCourseSummary[]>('/learning/source-courses?' + query, { signal: controller.signal })
      .then(value => {
        if (!controller.signal.aborted) setSourceCourses(value.filter(row =>
          studentId ? row.studentId === studentId && row.subject === subject : !row.studentId));
      })
      .catch(caught => { if (!controller.signal.aborted) setSourceError(caught.message); })
      .finally(() => { if (!controller.signal.aborted) setReadingSources(false); });
    return () => controller.abort();
  }, [studentId, subject, sourceRefresh]);
  React.useEffect(() => {
    function restore() {
      const saved = readCourseFilters(window.location.search);
      if (saved.type === (studentId ? 'adult' : 'primary')) saved.type = 'all';
      if (!studentId) saved.grade = 'all';
      setFilters(saved);
    }
    restore();
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [studentId]);
  function update(patch: Partial<CourseFilters>, replace = false) {
    const next = { ...filters, ...patch }; setFilters(next);
    const params = writeCourseFilters(new URLSearchParams(window.location.search), next);
    window.history[replace ? 'replaceState' : 'pushState'](null, '', '/studio?' + params);
  }
  const rows = libraryCourses(courses, studentId ? null : classroom, sourceCourses);
  const visible = filterLibraryCourses(rows, filters);
  const independentCourse = !studentId && !readingSources && !sourceError ? independentCourseAction(rows) : undefined;
  const lessonList = classroom?.course.units.flatMap(unit => unit.lectures.flatMap(lecture => lecture.lessons)) ?? [];
  const reading = classroom?.readingProgress ?? classroom?.progress ?? [];
  const progress = new Map(reading.map(row => [row.lessonId, row]));
  const recent = classroomVisits(classroom).find(row=>lessonList.some(lesson=>lesson.id===row.lessonId));
  const nextLesson = lessonList.find(lesson => lesson.id === recent?.lessonId && !recent.completed) ?? lessonList.find(lesson => !progress.get(lesson.id)?.completed) ?? lessonList[0];
  function link(base: string) {
    const [pathname, query] = base.split('?'), params = writeCourseFilters(new URLSearchParams(query), filters);
    if (!studentId) params.set('courseScope', 'adult');
    else if (pathname === '/studio/classroom') { params.set('returnStudent', studentId); params.set('returnSubject', subject); }
    else { params.set('student', studentId); params.set('subject', subject); }
    return pathname + '?' + params;
  }
  function resume(row: LibraryCourse) {
    if (row.sourceCourse) return link(sourceLessonHref(row.sourceCourse));
    const course = row.course;
    if (!course) {
      const saved = progress.get(nextLesson?.id);
      return link('/studio/classroom?' + new URLSearchParams({ ...(nextLesson ? { lesson: nextLesson.id } : {}), ...(saved ? { session: saved.sessionId } : {}) }));
    }
    const next = nextFor(course);
    return course.status !== 'draft' && next?.teaching?.teaching.reviewStatus === 'approved'
      ? link('/studio/classroom?' + new URLSearchParams({ studioCourseId: course.id, lesson: next.id, returnStudent: course.studentId, returnSubject: course.subject }))
      : link('/studio?' + new URLSearchParams({ view: 'courses', course: course.id }));
  }
  function actionHref(row: LibraryCourse) {
    if (row.state !== 'complete') return resume(row);
    if (row.sourceCourse) return link('/studio/source-courses?course=' + encodeURIComponent(row.id));
    return row.course ? link('/studio?view=courses&course=' + encodeURIComponent(row.id)) : link('/studio/classroom?panel=practices');
  }
  function actionTitle(row: LibraryCourse) {
    if (row.state === 'complete') return '核对练习与单元表现';
    if (row.sourceCourse) return row.sourceCourse.adoptedVisit?.title ?? row.sourceCourse.nextLessonTitle ?? '查看课程';
    return (row.course ? nextFor(row.course)?.title : nextLesson?.title) ?? '查看课程';
  }
  const lastHref = independentCourse?.lastStudied ? independentCourse.sourceCourse
    ? link(sourceLessonHref(independentCourse.sourceCourse, 'last'))
    : recent && link('/studio/classroom?' + new URLSearchParams({lesson:recent.lessonId,session:recent.sessionId}))
    : undefined;
  const lastTitle = independentCourse?.sourceCourse
    ? independentCourse.sourceCourse.adoptedVisit?.title ?? independentCourse.sourceCourse.lastLessonTitle
    : lessonList.find(lesson => lesson.id === recent?.lessonId)?.title;
  function nextFor(course: StudioCourse) {
    const lessons = course.units.flatMap(unit => unit.lessons).filter(lesson => lesson.kind === 'learn');
    return lessons.find(lesson => lesson.id === course.learningProgress?.lastLessonId && !course.learningProgress?.viewedLessonIds.includes(lesson.id)) ?? lessons.find(lesson => !course.learningProgress?.viewedLessonIds.includes(lesson.id)) ?? lessons[0];
  }
  const reference = new Date(); reference.setHours(0, 0, 0, 0); reference.setDate(reference.getDate() - (reference.getDay() + 6) % 7 + weekOffset * 7);
  const days = Array.from({ length: 7 }, (_, index) => { const day = new Date(reference); day.setDate(day.getDate() + index); return day; });
  const activityDates = [
    ...reading.filter(row => row.completed && lessonList.some(lesson => lesson.id === row.lessonId)).map(row => row.updatedAt),
    ...rows.flatMap(row => row.sourceCourse?.readLessonActivityDates ?? [])
  ].map(date => new Date(date).toDateString());
  const dayCounts = days.map(day => activityDates.filter(date => date === day.toDateString()).length);
  const filtered = Object.keys(filters).some(key => filters[key as keyof CourseFilters] !== defaultCourseFilters[key as keyof CourseFilters]);
  const emptyScope = studentId && !rows.length && !filtered && !sourceError ? studentId + '/' + subject : '';
  const expanded = !emptyScope || expandedFor===emptyScope;
  return <section className="ws-courses"><div className="ws-course-main"><header className="ws-page-title"><h1>我的课程</h1><Link className="ws-source-course-entry" href={link('/studio/source-courses?new=1')}>从资料创建 →</Link><button onClick={onCreate}>＋ 创建课程</button></header>
    <div className="ws-course-filters"><div role="tablist" aria-label="课程状态">{(['all', 'new', 'active', 'complete'] as const).map((value, index) => <button key={value} role="tab" aria-selected={filters.state === value} onClick={() => update({ state: value })}>{['全部', '未开始', '进行中', '已完成'][index]}</button>)}</div>
      <label>⌕<input aria-label="搜索课程" maxLength={180} placeholder="搜索名称、目标、教材…" value={filters.query} onChange={event => update({ query: event.target.value }, true)}/></label></div>
    {emptyScope && <button type="button" className="ws-filter-toggle" aria-controls={optionsId} aria-expanded={expanded}
      onClick={()=>setExpandedFor(expanded ? '' : emptyScope)}>{expanded ? '收起筛选' : '按年级、类型和来源筛选'} {expanded ? '⌃' : '⌄'}</button>}
    <div id={optionsId} className={expanded ? '' : 'ws-filters-compact'}>
    <div className="ws-library-options">
      <label>课程类型<select aria-label="课程类型" value={filters.type} onChange={event => update({ type: event.target.value as CourseFilters['type'] })}>
        <option value="all">全部类型</option>{studentId ? <option value="primary">学生学习课</option> : <option value="adult">成人独立课</option>}
      </select></label>
      {studentId && <label>课程年级<select aria-label="课程年级" value={filters.grade} onChange={event => update({ grade: event.target.value })}>
        <option value="all">全部年级</option>
        {Array.from({ length: 12 }, (_, index) => <option key={index} value={index + 1}>{index + 1}年级</option>)}
        <option value="unknown">未标年级</option>
      </select></label>}
      <label>内容来源<select aria-label="内容来源" value={filters.source} onChange={event => update({ source: event.target.value as CourseFilters['source'] })}>
        <option value="all">全部来源</option><option value="authored">自编主题课程</option><option value="curriculum">教材与学习范围课程</option>
        <option value="ai-topic">AI 主题课</option><option value="material">资料与导入课程</option>
      </select></label>
      <label>最近学习<select aria-label="最近学习" value={filters.recent} onChange={event => update({ recent: event.target.value as CourseFilters['recent'] })}><option value="all">不限时间</option><option value="7">近7天</option><option value="30">近30天</option></select></label>
      <label>排序<select aria-label="课程排序" value={filters.sort} onChange={event => update({ sort: event.target.value as CourseFilters['sort'] })}><option value="recent">最近学习</option><option value="added">最近添加</option><option value="title">课程名称</option></select></label>
    </div>
    <div className="ws-library-result"><p role="status">显示 {visible.length} / {rows.length} 门课程</p>{filtered && <button onClick={() => update(defaultCourseFilters)}>清除筛选</button>}</div>
    {studentId && filters.grade !== 'all' && <p className="ws-library-meaning">仅筛选课程，不修改档案年级。</p>}
    {filters.state === 'complete' && <p className="ws-library-meaning">“已完成”指讲解已读，练习、项目和测量另计。</p>}
    </div>
    {sourceError&&<p role="alert" className="ws-library-source-error">资料课程暂未读取，尚未计入上面的列表。{sourceError}<button onClick={()=>setSourceRefresh(value=>value+1)}>重试读取资料课程</button></p>}
    {canAddTemplate && studentId && subject === 'math' && <StudyTemplates key={studentId} studentId={studentId} filters={filters}
      onAdded={templateAdded} onVisibility={setTemplateListed} reading={readingSources} courses={sourceCourses} link={link} />}
    {added && <p className="ws-library-meaning" role="status">已添加《{added}》，课程进度单独保存在当前学习档案中。</p>}
    <div className="ws-course-library">{visible.map(row => {
      const label = row.sourceCourse?.origin === 'study-template' ? '课程年级 ' + row.grade + ' 年级 · 数学上册'
        : row.source === 'ai-topic' ? 'AI 主题课'
        : row.sourceCourse?.origin === 'primary-library' ? row.grade + '年级 · 小学课程库'
        : row.sourceCourse ? row.sourceCourse.studentId ? '学生资料课' : '成人资料课'
        : row.type === 'adult' ? '成人独立课' : row.course?.grade + '年级 · ' +
          ({ math: '数学', chinese: '语文', english: '英语', chemistry: '化学' }[row.course!.subject]);
      const unitCount = row.sourceCourse ? row.sourceCourse.units?.length : row.course?.units.length ?? classroom?.course.units.length;
      const body = <><div>
        <small>{label}</small><h2>{row.title} {row.state === 'new' && <em>新</em>}</h2>
        <div className="ws-ticket-meta">
          <span><small>来源</small>{row.sourceCourse ? sourceCourseBasis(row.sourceCourse) : row.source === 'authored' ? 'StudyAgent 自编'
            : row.course?.status === 'draft' ? '预设课程 · 待添加' : '已确认学习范围'}</span>
          <span><small>课程结构</small>{row.sourceCourse?.adoptedVisit?'已采用部分课节':(unitCount ? unitCount + ' 单元 · ' : '')+row.total+' 微课'}</span>
        </div>
        <p className="ws-ticket-state">{row.state === 'complete' ? '讲解已读' : row.state === 'active' ? '进行中' : '未开始'}
          {row.lastStudied && <time> · {new Date(row.lastStudied).toLocaleDateString('zh-CN')}</time>}
        </p>
      </div><CourseCover/>
        {row.sourceCourse?.adoptedVisit ? <p className="ws-ticket-progress">整课待确认</p> :
        <div className="ws-ticket-progress" aria-label={`讲解已读 ${row.viewed} / ${row.total}`}><i style={{ width: (row.viewed / Math.max(1, row.total) * 100) + '%' }}/><span>{row.viewed} / {row.total} 讲</span></div>}</>;
      return <article className="ws-course-ticket" key={row.id} data-course-type={row.type} data-course-state={row.state}>
        {row.course ? <button className="ws-ticket-main" onClick={() => onOpen(row.course!)} aria-label={'打开课程：' + row.title}>{body}</button> : <Link className="ws-ticket-main" href={row.sourceCourse?link('/studio/source-courses?course='+row.id):link('/studio/classroom')} aria-label={'打开课程：' + row.title}>{body}</Link>}
        <Link className="ws-ticket-next" ref={node => {
          if (node && row.id === newCourseFocus.current) { newCourseFocus.current = null; node.focus(); }
        }} href={actionHref(row)}>
          <small>{row.state === 'active' ? '继续断点' : '接下来'}</small>
          <em>{row.state === 'complete' ? '复盘' : '讲座'}</em>
          <b>{actionTitle(row)}</b>
          <span>{row.course?.status === 'draft' ? '查看课程与考核 →' : row.state === 'complete' ? '查看课程记录 →' : row.state === 'new' ? '开始学习 →' : '继续学习 →'}</span>
        </Link>
      </article>;
    })}
      {!visible.length && readingSources && <p role="status">正在读取资料课程…</p>}
      {!visible.length && !readingSources && !sourceError && (studentId && !filtered
        ? <div className="ws-empty ws-add-course"><h2>{templateListed ? '也可以按已学范围选课' : '这门学科还没有课程'}</h2>
          <p>先确认教材和已学范围，再选择要学习的课时或知识点。</p>
          <div>
            <Link href={workspaceHref('assessment', { studentId, subject })}>确认已学范围</Link>
            <button type="button" onClick={event => onAdd(event.currentTarget)}>按学习范围添加课程</button>
          </div>
        </div>
        : <div className="ws-empty"><h2>{templateListed ? '已加入的课程中暂无匹配项' : filters.query ? '没有匹配的课程' : filters.state === 'complete' ? '还没有完成的课程' : '当前条件下没有课程'}</h2>
          <p>清除筛选，或调整类型、来源和学习时间。</p><button onClick={() => update(defaultCourseFilters)}>查看全部课程</button></div>)}
    </div></div>
    <aside className="ws-course-summary">{independentCourse && <section>
      <header><span>{weekOffset === 0 ? '本周' : reference.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' }) + ' 起'}</span>
        <div><button aria-label="上一周学习记录" onClick={() => setWeekOffset(value => value - 1)}>‹</button>
          <button aria-label="下一周学习记录" disabled={weekOffset >= 0} onClick={() => setWeekOffset(value => value + 1)}>›</button></div></header>
      <h2>已读 {dayCounts.reduce((sum, value) => sum + value, 0)} 个微课</h2><p>成人独立课已读微课的最近学习日期。</p><div className="ws-week-strip">{days.map((day, index) => <div key={index} data-today={day.toDateString() === new Date().toDateString()}><small>{['一', '二', '三', '四', '五', '六', '日'][index]}</small><b>{dayCounts[index]}</b></div>)}</div>
      <Link className="ws-resume-card" href={lastHref ?? actionHref(independentCourse)}>
        <small>{lastHref ? '上次学习' : '开始成人独立课'}</small>
        <b>{independentCourse.title}</b><span>{lastTitle || actionTitle(independentCourse)} →</span>
      </Link>
      {lastHref && lastHref !== actionHref(independentCourse) &&
        <Link className="ws-tool-link" href={actionHref(independentCourse)}>
          {independentCourse.state === 'complete' ? '复盘' : '下一步'} · {actionTitle(independentCourse)} <span>→</span>
        </Link>}
    </section>}
      <section><h2>学习工具</h2><Link className="ws-tool-link" href={link('/studio?view=materials')}>资料与学案 <span>→</span></Link><Link className="ws-tool-link" href={link('/studio?view=calendar')}>安排学习时间 <span>→</span></Link><Link className="ws-tool-link" href={link('/studio?view=history')}>查看学习历史 <span>→</span></Link>{studentId && <Link className="ws-tool-link" href={programmingHref}><span>GESP C++ · 独立编程轨道<small className="ws-track-note">概念、跟踪、代码实现和保持分别记录</small></span><span>→</span></Link>}</section>
    </aside>
  </section>;
}
