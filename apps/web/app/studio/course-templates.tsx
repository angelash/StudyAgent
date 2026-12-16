'use client';
import * as React from 'react';
import Link from 'next/link';
import type { SourceCourseSummary, SourceCourseView, StudyCourseTemplate } from '@study-agent/contracts';
import { apiRequest, ApiRequestError } from '../../lib/api';
import { filterLibraryCourses, templateSearchText, type CourseFilters } from './course-library-state';

type Props = {
  studentId: string; filters: CourseFilters; courses: SourceCourseSummary[]; reading: boolean;
  link: (path: string) => string; onAdded: (course: SourceCourseSummary, focus: boolean) => void; onVisibility: (visible: boolean) => void;
};

export function StudyTemplates({ studentId, filters, courses, reading, link, onAdded, onVisibility }: Props) {
  const [templates, setTemplates] = React.useState<StudyCourseTemplate[]>([]);
  const [retry, refresh] = React.useReducer(n => n + 1, 0);
  const [error, setError] = React.useState('');
  const [pending, setPending] = React.useState('');
  const [confirmed, setConfirmed] = React.useState('');
  const operation = React.useRef<AbortController | null>(null);
  const endpoint = '/learning/source-courses/templates';
  React.useEffect(() => {
    const controller = new AbortController();
    setError(''); setTemplates([]); setConfirmed('');
    const params = new URLSearchParams({ studentId, subject: 'math' });
    void apiRequest<StudyCourseTemplate[]>(endpoint + '?' + params, { signal: controller.signal })
      .then(rows => { if (!controller.signal.aborted) setTemplates(rows.filter(row => row.subject === 'math')); })
      .catch(() => { if (!controller.signal.aborted) setError('可添加的自编课程暂未读取。'); });
    return () => { controller.abort(); operation.current?.abort(); operation.current = null; };
  }, [studentId, retry]);

  function confirmationKey(row: StudyCourseTemplate) {
    return JSON.stringify([studentId, row.id, row.version, row.grade, row.studentGrade]);
  }

  async function add(row: StudyCourseTemplate, trigger: HTMLButtonElement) {
    const crossGrade = row.studentGrade !== row.grade;
    if (operation.current || row.courseId || row.archived || crossGrade && confirmed !== confirmationKey(row)) return;
    const controller = new AbortController();
    operation.current = controller; setPending(row.id); setError('');
    try {
      const value = await apiRequest<SourceCourseView>(endpoint, { method: 'POST', signal: controller.signal,
        body: JSON.stringify({ studentId, subject: row.subject, templateId: row.id, version: row.version, confirmGradeDifference: crossGrade }) });
      if (controller.signal.aborted) return;
      if (value.studentId !== studentId || value.subject !== row.subject || value.origin !== 'study-template' ||
          value.grade !== row.grade || value.status !== 'active') throw Error('请重新读取当前档案的课程。');
      setTemplates(before => before.map(item => item.id === row.id ? { ...item, courseId: value.id } : item));
      setConfirmed('');
      onAdded(value, trigger.isConnected && (document.activeElement === trigger || document.activeElement === document.body));
    } catch (caught) {
      if (controller.signal.aborted) return;
      if (caught instanceof ApiRequestError && [401,403,404,409].includes(caught.status)) {
        setTemplates([]); setConfirmed(''); setError(caught.message);
      } else setError('暂时无法确认是否添加成功，请重新读取。重复添加会保留原有进度。');
    } finally {
      if (operation.current === controller) { operation.current = null; setPending(''); }
    }
  }
  const visible = templates.filter(row => {
    if (row.courseId && !row.archived && courses.some(course => course.id === row.courseId && course.status === 'active')) return false;
    return filterLibraryCourses([{ id: row.id, title: row.title, type: 'primary', grade: row.grade, source: 'authored',
      searchText: templateSearchText(row.title, row.goal, row.grade), state: 'new', viewed: 0, total: 0, added: null, lastStudied: null }], filters).length;
  });
  const listed = visible.length > 0 && !reading && !error;
  React.useEffect(() => { onVisibility(listed); }, [listed, onVisibility]);
  if (error) return <p className="ws-library-source-error" role="alert">{error}
    <button onClick={refresh}>重新读取可添加的课程</button></p>;
  if (!listed) return null;
  return <section className="ws-study-templates" aria-label="自编课程模板">
    <h2>{visible.some(row => !row.courseId && !row.archived) ? '可添加的自编课程' : '已添加的自编课程'}</h2>
    {visible.length > 0 && <p>随堂练习提供课程目标估计，不计入正式测量。</p>}
    {visible.map(row => {
      const key = confirmationKey(row), crossGrade = row.studentGrade !== row.grade;
      return <article key={key}>
        <div>
          <small>课程年级 {row.grade} 年级 · 数学上册　档案年级 {row.studentGrade} 年级</small>
          <h3>{row.title}</h3>
          <p>{row.goal}</p>
          {crossGrade && !row.courseId && !row.archived && <label>
            <input type="checkbox" checked={confirmed === key} disabled={!!pending}
              onChange={event => setConfirmed(event.target.checked ? key : '')} />
            确认跨年级添加，保留档案的 {row.studentGrade} 年级设置
          </label>}
        </div>
        {row.courseId ? <Link href={link('/studio/source-courses?' + new URLSearchParams({ course: row.courseId }))}>
          {row.archived ? '查看归档课程' : '打开已添加课程'}</Link>
          : !row.archived && <button type="button" disabled={!!pending || crossGrade && confirmed !== key}
              onClick={event => void add(row, event.currentTarget)}>{pending === row.id ? '正在添加…' : '添加到当前档案'}</button>}
      </article>;
    })}
  </section>;
}
