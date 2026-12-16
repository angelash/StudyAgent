'use client';

import * as React from 'react';
import type { CourseCraftView } from '@study-agent/contracts';
import type { CraftCommand } from '../../lib/course-craft-recovery';

type Plan = NonNullable<CourseCraftView['blueprint']>;
type Previous = NonNullable<Plan['previous']>;
type Props = {
  plan: Plan;
  single: boolean;
  blocked: boolean;
  pending: CraftCommand | null;
  submit: (path: 'outline' | 'outline-revision', body: Record<string, unknown>) => void;
};

function Version({ name, plan }: { name: string; plan: Plan | Previous }) {
  return <section>
    <h5>{name} · {plan.lessons.length} 节</h5>
    <strong>{plan.title}</strong>
    <p>{plan.overview}</p>
    {plan.scopeNote && <p>{plan.scopeNote}</p>}
    {(plan.units?.length ? plan.units : [{ title: '学习路线', objective: '', lessonIndices: plan.lessons.map((_, i) => i) }]).map((unit, index) =>
      <div key={index}>
        <h6>{unit.title}</h6>
        {unit.objective && <p>{unit.objective}</p>}
        <ol>{unit.lessonIndices.map(i => <li key={i} value={i + 1}>
          <strong>{plan.lessons[i]?.title}</strong>
          <p>{plan.lessons[i]?.objective}</p>
        </li>)}</ol>
      </div>)}
  </section>;
}

function ComparePlans({ plan, last }: { plan: Plan; last: Previous }) {
  const action = { edit: '修改', split: '拆分', deepen: '加深', revise: '调整' }[last.action];
  const target = last.lessonIndex == null ? '课程蓝图' : '原第 ' + (last.lessonIndex + 1) + ' 节';
  return <details className="sa-craft-diff">
    <summary>比较上一版 · 已{action}{target} · {last.lessons.length} 节 → {plan.lessons.length} 节</summary>
    <div>
      <Version name="上一版" plan={last}/>
      <Version name="当前版" plan={plan}/>
    </div>
  </details>;
}

export function BlueprintEditor({ plan, single, blocked, pending, submit }: Props) {
  const saved = pending?.path.endsWith('/outline-revision') && pending.body.fingerprint === plan.fingerprint ? pending.body : null;
  const [target, setTarget] = React.useState<number | 'all' | null>(() => {
    if (!saved?.instruction) return null;
    return typeof saved.lessonIndex === 'number' ? saved.lessonIndex : 'all';
  });
  const [instruction, setInstruction] = React.useState(typeof saved?.instruction === 'string' ? saved.instruction : '');
  const exhausted = plan.remainingAdjustments === 0;
  const limited = plan.maxLessons != null && plan.lessons.length >= plan.maxLessons;
  const last = plan.previous;
  const units = plan.units?.length ? plan.units : [{
    title: '学习路线', objective: '', lessonIndices: plan.lessons.map((_, i) => i)
  }];
  function toggle(next: number | 'all') {
    setTarget(previous => previous === next ? null : next);
    setInstruction('');
  }
  function reviseNode(index: number, action: 'edit' | 'split' | 'deepen') {
    const nodeFingerprint = plan.lessons[index]?.fingerprint;
    if (!nodeFingerprint || blocked || exhausted || action === 'split' && (limited || single)) return;
    submit('outline-revision', {
      action, lessonIndex: index, nodeFingerprint,
      ...(action === 'edit' ? { instruction: instruction.trim() } : {})
    });
  }
  function editor(index: number | 'all') {
    const whole = index === 'all';
    return <div className="sa-craft-adjustment">
      <textarea aria-label={whole ? '告诉AI如何调整课程蓝图' : '告诉 AI 如何修改第 ' + (index + 1) + ' 节'}
        maxLength={1000} value={instruction} disabled={blocked} onChange={event => setInstruction(event.target.value)}
        placeholder={whole ? '例如，先介绍生活中的例子，再讲解公式' : '例如，用分披萨说明相同分母的含义'}/>
      <button type="button" disabled={blocked || exhausted || instruction.trim().length < 3}
        onClick={() => whole ? submit('outline-revision', { instruction: instruction.trim() }) : reviseNode(index, 'edit')}>
        {whole ? '让 AI 调整蓝图' : '让 AI 修改本节'}
      </button>
    </div>;
  }
  return <>
    <div className="sa-craft-plan-meta">
      <strong>{plan.lessons.length} 节课</strong>
      {plan.remainingAdjustments != null && <span>{exhausted ? '调整次数已用完' : '还可调整 ' + plan.remainingAdjustments + ' 次'}</span>}
      {last && <button type="button" disabled={blocked} onClick={() =>
        submit('outline-revision', { action: 'undo', previousFingerprint: last.fingerprint })
      }>撤销上次调整</button>}
    </div>
    {last && <ComparePlans plan={plan} last={last}/>}
    {single ? <p>本次只讲一节，可修改讲法或加深内容。</p> : limited && <p>课程已达 {plan.maxLessons} 节上限，无法再拆分。</p>}
    <div className="sa-craft-map">
      {units.map((unit, index) =>
        <article key={index}>
          <header>
            <small>单元 {String(index + 1).padStart(2,'0')} · {unit.lessonIndices.length} 节</small>
            <h4>{unit.title}</h4>
            {unit.objective && <p>{unit.objective}</p>}
          </header>
          <ol>{unit.lessonIndices.map(i => {
            const lesson = plan.lessons[i];
            if (!lesson) return null;
            return <li key={i} value={i + 1}>
              <strong>{lesson.title}</strong>
              <p>{lesson.objective}</p>
              {lesson.fingerprint && <div className="sa-craft-node" role="group" aria-label={'第 ' + (i + 1) + ' 节操作'}>
                <button type="button" disabled={blocked || exhausted} aria-expanded={target === i}
                  onClick={() => toggle(i)}>{target === i ? '收起修改' : '修改'}</button>
                {!single && <button type="button" disabled={blocked || limited || exhausted} onClick={() => reviseNode(i, 'split')}>拆成两节</button>}
                <button type="button" disabled={blocked || exhausted} onClick={() => reviseNode(i, 'deepen')}>加深</button>
              </div>}
              {target === i && editor(i)}
            </li>;
          })}</ol>
        </article>)}
    </div>
    <button type="button" disabled={blocked || exhausted} aria-expanded={target === 'all'}
      onClick={() => toggle('all')}>我想调整课程蓝图</button>
    {target === 'all' && editor('all')}
    <div className="sa-craft-delivery">
      {!single && plan.lessons.length > 1 && <>
        <p>先看第一节的讲解提要，再决定是否继续。也可以一次生成整门课。</p>
        <button type="button" disabled={blocked} onClick={() => submit('outline', { delivery: 'first' })}>先生成第一节</button>
      </>}
      <button type="button" className="sa-craft-primary" disabled={blocked} onClick={() => submit('outline', {})}>看起来不错，继续生成详情</button>
    </div>
  </>;
}
