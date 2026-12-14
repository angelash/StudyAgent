'use client';
import * as React from 'react';
import Link from 'next/link';
import { objectiveEstimateLabels, type ObjectiveEstimateStatus, type SourceCourseView } from '@study-agent/contracts';
import { workspaceHref } from '../../../lib/workspace-navigation';
import { CourseLessonStatus } from '../course-activity';
import './course-tabs.css';

/**
 * 232 §4.2: AI and source courses use the same five tabs as textbook courses once they are open for learning.
 * The URL values match the textbook course page (`?panel=`); unknown values fall back to 单元.
 */
export type SourceCoursePanel = 'materials' | 'baseline' | 'outline' | 'practices' | 'checks';
export const sourceCoursePanels: readonly SourceCoursePanel[] = ['materials', 'baseline', 'outline', 'practices', 'checks'];
const names: Record<SourceCoursePanel, string> = { materials: '资料', baseline: '摸底', outline: '单元', practices: '练习', checks: '验证' };
export function restoreSourceCoursePanel(value: string | null): SourceCoursePanel {
  return sourceCoursePanels.find(panel => panel === value) ?? 'outline';
}

/** Without `enabled` (generation and review stages) the children render as one page, without tabs. */
export function SourceCourseTabs({ enabled, value, onChange, children }: {
  enabled: boolean; value: SourceCoursePanel; onChange: (panel: SourceCoursePanel) => void; children: React.ReactNode;
}) {
  const id = React.useId(), tabs = React.useRef<Array<HTMLButtonElement | null>>([]);
  if (!enabled) return <>{children}</>;
  function navigate(event: React.KeyboardEvent, index: number) {
    const count = sourceCoursePanels.length;
    const next = event.key === 'ArrowRight' ? (index + 1) % count : event.key === 'ArrowLeft' ? (index + count - 1) % count
      : event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : null;
    if (next === null) return;
    event.preventDefault(); onChange(sourceCoursePanels[next]); tabs.current[next]?.focus();
  }
  return <>
    <div className="cl-course-tabs sc-course-tabs" role="tablist" aria-label="课程面板">
      {sourceCoursePanels.map((panel, index) => <button key={panel} type="button" role="tab" id={id + '-tab-' + panel}
        ref={node => { tabs.current[index] = node; }} aria-selected={value === panel} aria-controls={id + '-panel'}
        tabIndex={value === panel ? 0 : -1} onKeyDown={event => navigate(event, index)} onClick={() => onChange(panel)}>{names[panel]}</button>)}
    </div>
    <div id={id + '-panel'} className="sc-course-panel" role="tabpanel" aria-labelledby={id + '-tab-' + value}>{children}</div>
  </>;
}

const estimateOrder: ObjectiveEstimateStatus[] = ['likely_met', 'needs_practice', 'insufficient', 'not_attempted'];

/** 摸底: what the blueprint started from, the pre-course short test (passed as children) and its per-objective estimates. */
export function SourceCourseBaselinePanel({ row, children }: { row: SourceCourseView; children?: React.ReactNode }) {
  const objectives = row.journey?.objectives ?? [], planned = row.plannedFrom;
  const shortTest = row.journey?.baselineCheck, current = shortTest && shortTest !== 'not_configured' ? shortTest.current : null;
  const titles = new Map(current?.targets.map(target => [target.lessonId, target.title]) ?? []);
  const counts = objectives.reduce<Record<string, number>>((sum, item) => ({ ...sum, [item.status]: (sum[item.status] ?? 0) + 1 }), {});
  const context = row.studentId && row.subject ? { studentId: row.studentId, subject: row.subject } : null;
  const groups = planned ? ([['稳固', planned.secure], ['不稳固', planned.fragile], ['学习中', planned.learning]] as const) : [];
  return <section className="sc-loop-panel" aria-label="课程摸底">
    <header><small>BASELINE · 摸底</small><h2>摸底：从哪里讲起</h2></header>
    {planned ? <div className="sc-loop-block"><h3>蓝图参考的正式测量</h3><p>{planned.notice}</p>
      {groups.filter(([, items]) => items.length).map(([label, items]) => <p key={label}><b>{label}：</b>{items.join('、')}</p>)}
      <small>蓝图纳入的最近一次测量时间为 {new Date(planned.measuredAt).toLocaleString('zh-CN')}。</small>
      {!!planned.insufficientCount && <p>另有 {planned.insufficientCount} 个知识点证据不足，未纳入蓝图。</p>}
      {!!planned.omittedCount && <p>另有 {planned.omittedCount} 个已测知识点因长度限制未纳入蓝图。</p>}</div>
      : <p className="sc-loop-empty">{row.origin ? '本课沿用已有讲解和随堂题。课前短测与随堂练习分别记录，均不进入正式测量。'
        : !row.studentId ? '这门课没有绑定学习档案，生成时没有正式测量可参考，蓝图按课程目标从头编排。'
        : !row.permissions.manage ? '蓝图参考的测量结果只对课程创建者显示。'
          : '暂无与当前已学范围一致的蓝图测量记录。未测内容不算薄弱，可以先做课前短测。'}</p>}
    {children}
    {current && current.activity.practice.summary.answered > 0 && <section className="sc-loop-block" aria-label="开课前短测结果"><h3>开课前短测结果（估计）</h3>
      <p>按课时目标汇总这组短测的首次作答。一个目标作答少于 3 题时显示「证据不足」。</p>
      <ul className="sc-loop-objectives">{current.objectives.map(item => <li key={item.lessonId}><b>{titles.get(item.lessonId) ?? item.objective}</b>
        <span>{objectiveEstimateLabels[item.status]}</span><small>已答 {item.answered}/{item.total} · 独立答对 {item.independentCorrect}</small></li>)}</ul></section>}
    <div className="sc-loop-block"><h3>随堂题首答（估计）</h3>
      <p>各课随堂题的首次作答按课时目标汇总，会随学习变化，不进入知识点掌握度。</p>
      {objectives.length ? <ul className="sc-loop-counts">{estimateOrder.map(status => <li key={status} data-status={status}>
        <b>{counts[status] ?? 0}</b><span>{objectiveEstimateLabels[status]}</span></li>)}</ul>
        : <p className="sc-loop-empty">这门课还没有可汇总的课时目标。</p>}
    </div>
    {context && <Link className="sc-loop-link" href={workspaceHref('assessment', context)}>打开知识诊断（正式测量）→</Link>}
  </section>;
}

/** 练习: each lesson's classroom practice in one list, plus the course project. Opens the existing pages only. */
export function SourceCoursePracticePanel({ row, practiceHref, children }: {
  row: SourceCourseView; practiceHref: (lessonId: string, sessionId?: string) => string; children?: React.ReactNode;
}) {
  return <section className="sc-loop-panel" aria-label="课程练习">
    <header><small>PRACTICE · 练习</small><h2>练习：每课随堂题</h2>
      <p>首次作答原样保留，提示后答对按一半计入课程目标估计；不算作正式掌握。</p></header>
    {row.status !== 'active' ? <p className="sc-loop-empty">课程已归档，不能开始新的练习；原有作答仍保留在各课课堂记录中。</p> :
      <ol className="sc-loop-practices">{row.lessons.map((lesson, index) => {
        const activity = row.journey?.lessons.find(item => item.lessonId === lesson.id);
        return <li id={'sc-return-'+lesson.id} tabIndex={-1} key={lesson.id}><div><small>LESSON {String(index + 1).padStart(2, '0')}</small><b>{lesson.title}</b>
          <span>{lesson.questions.length} 道随堂题</span></div><CourseLessonStatus value={activity}/>
          <Link href={practiceHref(lesson.id, activity?.practice.sessionId ?? undefined)}>
            {activity?.practice.sessionId ? '继续练习 →' : '进入课堂练习 →'}</Link></li>;
      })}</ol>}
    {children}
  </section>;
}
