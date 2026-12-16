'use client';

import * as React from 'react';
import Link from 'next/link';
import type { CourseCraftView, SourceCourseGenerationView } from '@study-agent/contracts';

type Preview = NonNullable<CourseCraftView['preview']>;
type DeliveryProps = {
  run: CourseCraftView;
  preview: Preview;
  blocked: boolean;
  submit: (action: 'adopt-lesson' | 'continue', body: Record<string, unknown>) => void;
};

function classroomLink(run: CourseCraftView, preview: Preview) {
  const { lessonId, sessionId } = preview;
  if (!run.courseId || !lessonId || !sessionId || run.studentId && !run.subject) return null;
  return '/studio/classroom?' + new URLSearchParams({
    sourceCourseId: run.courseId, lesson: lessonId, session: sessionId,
    ...(run.studentId ? { returnStudent: run.studentId, returnSubject: run.subject! } : { courseScope: 'adult' })
  });
}

export function CraftDelivery({ run, preview, blocked, submit }: DeliveryProps) {
  const { reviewed, planned, lesson, lessonIndex, lessonTitle } = preview;
  const ready = run.status === 'lesson_ready';
  const classroom = classroomLink(run, preview);
  const adopted = classroom && lessonIndex === reviewed - 1;
  if (!ready && !classroom) return null;
  return <section className="sa-craft-preview" aria-label="分节生成">
    {ready && <>
      <small>已复核 {reviewed} / {planned} 节 · 已暂停生成</small>
      {preview.blocked ? <p role="alert">课程来源、学习范围或复核记录已变化。请保留原课堂并重新规划。</p>
        : lesson ? <>
          <h3>第 {reviewed} 节 · {lesson.title}</h3>
          <p>{lesson.objective}</p>
          <h4>讲解开头</h4><p>{lesson.introduction}</p>
          <h4>本节小结</h4><p>{lesson.summary}</p>
          <button className="sa-craft-primary" type="button" disabled={blocked}
            onClick={() => submit('adopt-lesson', {})}>采用本节并创建课堂</button>
          <p>也可以直接继续生成，稍后确认整门课再学习这一节。</p>
        </> : adopted ? <p>本节已采用，课堂已保存。你可以先学这一节，也可以继续生成。</p>
          : <p>本节尚未采用，请在生成整门课后核对内容。</p>}
    </>}
    {classroom && <Link href={classroom}>进入已采用的课堂{lessonIndex != null && ' · 第 ' + (lessonIndex + 1) + ' 节'}{lessonTitle && ' ' + lessonTitle} →</Link>}
    {ready && !preview.blocked && reviewed < planned && <footer>
      <button type="button" disabled={blocked} onClick={() => submit('continue', { scope: 'next' })}>生成下一课</button>
      <button type="button" disabled={blocked} onClick={() => submit('continue', { scope: 'all' })}>生成剩余全部</button>
      {planned - reviewed === 1 && <small>只剩最后一节，生成后即可核对整门课。</small>}
    </footer>}
  </section>;
}

export function LessonProgress({ progress, running }: { progress: SourceCourseGenerationView; running: boolean }) {
  const { plannedLessons: planned, draftedLessons: drafted, reviewedLessons: reviewed, reviews } = progress;
  if (!planned) return null;
  const decisions = new Map(reviews.map(item => [item.lessonIndex, item]));
  return <details className="sa-craft-lessons">
    <summary>
      <span>逐节进度 · 已编写 {drafted} / {planned} 节 · 已复核 {reviewed} 节</span>
      <progress aria-label="课程复核进度" value={reviewed} max={planned}/>
    </summary>
    <ol>{Array.from({ length: planned }, (_, index) => {
      const review = decisions.get(index);
      const state = review ? (review.decision === 'pass' ? '复核通过' : review.decision === 'revised' ? '已修订' : '需人工核对')
        : index < drafted ? (running && progress.stage === 'reviewing' ? '复核中' : '待复核')
        : index === drafted && running && progress.stage === 'writing' ? '编写中' : '待编写';
      return <li key={index} data-checked={Boolean(review)}>
        <span>第 {index + 1} 节{review && ' · ' + review.lessonTitle}</span>
        <strong>{state}</strong>
      </li>;
    })}</ol>
  </details>;
}
