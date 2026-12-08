'use client';
import { RetentionEvidenceSummary } from './retention-evidence';
import * as React from 'react';
import type { DiagnosticHypothesis, DiagnosticReport, DiagnosticStudyTrace, GuidancePlanView,
  KnowledgeAtom, LearningScope, MasteryEstimate, StudyTraceNode } from '@study-agent/contracts';
import { ApiRequestError, apiRequest } from '../lib/api';
import { AnswerEvidenceView } from './answer-evidence-view';
import { EvidenceFeedbackForm } from './evidence-feedback';
import { ComponentObservations, DiagnosticEvidence, DiagnosticEvidenceReferences, ObservedPerformance } from './diagnostic-evidence';
import { ReportPlanPath, type ReportPlanRead } from './report-plan-path';
import { ControlledContrastEvidence } from './controlled-contrast-evidence';
import { ControlledGuidancePanel } from './controlled-guidance-panel';
import { ControlledContrastPlanner } from './controlled-contrast-planner';
import { requestControlledCopyExit } from './controlled-copy-exit';
import { ReportStudyTrace } from './report-study-trace';
import { KnowledgeNodeGraph, type KnowledgeGraphNode } from './knowledge-node-graph';
import './knowledge-report-workspace.css';

const statusLabels: Record<MasteryEstimate['status'], string> = { unknown: '尚未测量', insufficient: '证据待补充', learning: '继续巩固', fragile: '还需验证', secure: '证据较稳定' };
const hypothesisLabels: Record<DiagnosticHypothesis['status'], string> = { proposed: '待验证', testing: '验证中', supported: '现有证据支持继续核查', contradicted: '已有反证', inconclusive: '证据不一致', monitoring: '持续观察', resolved: '后续验证已通过', reopened: '需要再次核查', withdrawn: '原依据已撤回' };
const dimensions = [['understanding', '理解'], ['procedure', '操作'], ['transfer', '迁移'], ['retention', '保持']] as const;
const percent = (value: number | null | undefined) => value !== null && value !== undefined && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;

export function KnowledgeReportWorkspace({
  ownerId, report, plans, currentPlan, planRead, busy, analysisNeedsUpdate, curriculum, scope, embedded, lessonHref,
  onRetryPlans, onVerify, onPreviewPoint, onOpenPlan, onAccessLost,
}: {
  ownerId: string; report: DiagnosticReport; plans: GuidancePlanView[]; currentPlan: GuidancePlanView | null; planRead: ReportPlanRead;
  busy: boolean; analysisNeedsUpdate: boolean; onRetryPlans: () => void; onVerify: (hypothesis?: DiagnosticHypothesis, atomId?: string) => void;
  curriculum: KnowledgeAtom[]; scope: LearningScope | null; embedded: boolean; lessonHref?: (node: StudyTraceNode) => string | undefined;
  onPreviewPoint: (hypothesis: DiagnosticHypothesis | undefined, atomId: string, returnAtomId: string) => void;
  onOpenPlan?: (plan: GuidancePlanView) => void; onAccessLost: () => void;
}) {
  const points = React.useMemo(() => {
    const rows = new Map<string, { id: string; name: string; estimate?: MasteryEstimate }>();
    for (const estimate of report.estimates) rows.set(estimate.atomId, { id: estimate.atomId, name: estimate.atomName, estimate });
    for (const atom of report.definitionContext?.atoms ?? []) if (!rows.has(atom.id)) rows.set(atom.id, { id: atom.id, name: atom.name });
    for (const row of report.componentObservations ?? []) if (!rows.has(row.atomId)) rows.set(row.atomId, { id: row.atomId, name: row.atomName });
    for (const id of [...report.unmeasuredAtomIds, ...report.hypotheses.map(row => row.atomId), ...(report.controlledCauses??[]).map(row=>row.atomId)]) if (!rows.has(id)) rows.set(id, { id, name: '历史目标 ' + (rows.size + 1) + '（名称待核对）' });
    return [...rows.values()];
  }, [report]);
  const firstPoint = report.evidence.find(row => row.status === 'scored' && row.correct === false &&
    row.disposition === 'answered' && !row.priorExposure && !row.hintLevel)?.atomId ?? points[0]?.id ?? '';
  const [selected, setSelected] = React.useState(firstPoint), [query, setQuery] = React.useState(''), [notice, setNotice] = React.useState('');
  const [studyNodes, setStudyNodes] = React.useState<StudyTraceNode[]>([]);
  const [traceError, setTraceError] = React.useState(false), [traceRetry, setTraceRetry] = React.useState(0);
  const onTraceAccessLost = React.useRef(onAccessLost);
  onTraceAccessLost.current = onAccessLost;
  const origin = report.definitionContext?.origin;
  React.useEffect(() => {
    setStudyNodes([]);
    setTraceError(false);
    if (origin !== 'started') return;
    const controller = new AbortController();
    const url = `/diagnostics/sessions/${encodeURIComponent(report.sessionId)}/study-trace`;
    void apiRequest<DiagnosticStudyTrace>(url, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      if (result.sessionId !== report.sessionId || result.studentId !== report.studentId || result.subject !== report.subject) {
        setTraceError(true);
      } else setStudyNodes(result.nodes);
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (error instanceof ApiRequestError && [401, 403].includes(error.status)) onTraceAccessLost.current();
      else setTraceError(true);
    });
    return () => controller.abort();
  }, [ownerId, report.sessionId, report.studentId, report.subject, origin, traceRetry]);
  React.useEffect(() => {
    if (embedded) return;
    const restore = () => {
      const params = new URLSearchParams(window.location.search), requested = params.get('reportAtom');
      if (params.get('session') !== report.sessionId) return;
      if (requested && points.some(row => row.id === requested)) { setSelected(requested); setNotice(''); }
      else {
        setSelected(firstPoint);
        if (requested) { params.delete('reportAtom'); window.history.replaceState({}, '', '?' + params.toString()); setNotice('链接中的知识点不在这份报告中，已返回本报告的有效目标。'); }
      }
    };
    restore(); window.addEventListener('popstate', restore); return () => window.removeEventListener('popstate', restore);
  }, [embedded, report.sessionId, points, firstPoint]);
  const point = points.find(row => row.id === selected) ?? points[0];
  function choose(id: string) {
    if (!points.some(row => row.id === id)) return;
    requestControlledCopyExit(()=>{
    setSelected(id); setNotice('');
    if (embedded) return;
    const params = new URLSearchParams(window.location.search); params.set('studentId', report.studentId); params.set('subject', report.subject); params.set('session', report.sessionId); params.set('reportAtom', id);
    if (params.toString() !== new URLSearchParams(window.location.search).toString()) window.history.pushState({}, '', '?' + params.toString());
    });
  }
  const canVerify = !busy && !analysisNeedsUpdate && report.status === 'completed' && report.definitionContext?.origin !== 'unavailable';
  const visible = points.filter(row => row.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const definition = report.definitionContext?.atoms.find(row => row.id === point?.id), estimate = point?.estimate;
  const traceRoot = studyNodes.find(row => row.id === point?.id);
  const reportGraph = React.useMemo(() => {
    const targets = new Set(report.coverage.filter(row => row.role === 'target').map(row => row.atomId));
    const definitions = new Map(studyNodes.map(row => [row.id, row]));
    return points.filter(row => targets.has(row.id)).map((row): KnowledgeGraphNode => ({
      id: row.id, name: row.name, status: row.estimate?.status ?? 'unknown',
      prerequisiteIds: definitions.get(row.id)?.prerequisiteIds ?? [],
    }));
  }, [points, report.coverage, studyNodes]);
  const mastery = percent(estimate?.mastery), lower = percent(estimate?.lower), upper = percent(estimate?.upper);
  const validRange = mastery !== null && lower !== null && upper !== null && lower <= mastery && mastery <= upper;
  const evidence = report.evidence.filter(row => row.atomId === point?.id), hypotheses = report.hypotheses.filter(row => row.atomId === point?.id);
  const controlledCauses=(report.controlledCauses??[]).filter(row=>row.atomId===point?.id);
  const currentIds = new Set(report.evidence.map(row => row.id));
  const historicalIds = estimate?.evidenceIds.filter(id => !currentIds.has(id)) ?? [];
  const selfReports = evidence.filter(row => row.disposition === 'dont_know').length;
  return <section className="knowledge-report" aria-label="知识点工作区"><header className="kr-heading"><div><span>KNOWLEDGE / 一点一点看清</span><h3>知识掌握与证据范围</h3></div><p>选一个知识点，把表现、可能原因和下一步放在一起。</p></header>
    {notice && <p role="status" className="kr-caution">{notice}</p>}
    {reportGraph.length > 0 && <section className="kr-overview" aria-label="本组知识图谱">
      <h4>本组知识图谱</h4>
      <KnowledgeNodeGraph nodes={reportGraph} selected={point?.id ?? ''} label="本组评测目标" onSelect={choose} />
      {traceError && <p role="alert">先修关系暂时未能读取。<button className="studio-text-button" onClick={() => setTraceRetry(value => value + 1)}>重试读取先修关系</button></p>}
    </section>}
    {!points.length ? <p>这份记录尚没有可核对的知识点，请保留原作答并重新确认学习范围。</p> : <div className="kr-layout"><aside className="kr-directory" aria-label="本报告知识点目录"><label>查找知识点<input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="输入知识点名称" /></label><p>{visible.length} / {points.length} 个知识点</p>
      <div className="kr-points">{visible.map(row => <button key={row.id} type="button" aria-label={'查看知识点：' + row.name} aria-pressed={row.id === point.id} onClick={() => choose(row.id)}><strong>{row.name}</strong><span>{row.estimate ? statusLabels[row.estimate.status] : '尚未独立测量'}</span></button>)}</div>
      {!visible.length && <div><p>没有匹配的知识点。当前详情仍保留。</p><button className="studio-text-button" onClick={() => setQuery('')}>清空搜索</button></div>}
    </aside><div className="kr-detail" key={point.id}><header><span className="studio-badge">{estimate ? statusLabels[estimate.status] : '尚未独立测量'}</span><h3>{point.name}</h3></header>
      {traceRoot && <ReportStudyTrace report={report} studyNodes={studyNodes} root={traceRoot} curriculum={curriculum} scope={scope}
        canAct={canVerify} lessonHref={lessonHref} onPreview={(hypothesis, atomId, returnAtomId) =>
          requestControlledCopyExit(() => onPreviewPoint(hypothesis, atomId, returnAtomId))} />}
      <section aria-label="本点冻结目标"><h4>当时要测什么</h4>{definition && report.definitionContext?.origin === 'started' ? <><p><strong>目标：</strong>{definition.objective}</p><p><strong>成功标准：</strong>{definition.successCriterion}</p></> : <p>这份历史记录未保留可核对的目标定义。保留当时表现，重新确认范围后再测当前能力。</p>}</section>
      <section aria-label="本点量化与未知项"><h4>目前的证据说明什么</h4><div className="kr-quant"><strong>{mastery === null ? '尚未形成有效估计' : mastery + '%'}</strong><p>{mastery === null ? '未测不等于零分。需要新的独立作答来补充。' : '当前记录的参考估计，继续结合题目表现核对。'}</p></div>
        {validRange ? <><div className="kr-interval" role="img" aria-label={'参考估计' + mastery + '%，区间' + lower + '%至' + upper + '%'}><span style={{ left: lower + '%', width: (upper - lower) + '%' }} /><i style={{ left: mastery + '%' }} /></div><p>参考区间 {lower}% – {upper}%。区间越宽，越需要补充证据。</p></> : mastery !== null && <p>估计区间暂时无法核对。</p>}
        <div className="kr-dimensions">{dimensions.map(([key, label]) => { const row = estimate?.dimensions.find(item => item.dimension === key), value = percent(row?.mastery); return <div key={key}><span>{label}</span><strong>{value === null ? '未测' : value + '%'}</strong></div>; })}</div>
        <p>{estimate?.scoredCount ?? 0} 条计入估计的记录 · {estimate?.independentFamilies ?? 0} 个题族；相同结构的变式合并考虑。</p>
        {selfReports > 0 && <p className="kr-caution">本组有 {selfReports} 次选择暂时不会。{['rule-estimate-v3','rule-estimate-v4'].includes(report.measurementVersion ?? estimate?.algorithmVersion ?? '') ?
          '这是孩子的自述，不计入能力估计或独立样本；原任务记录保留，原因仍需新的实际作答验证。' :
          '这份历史报告按当时方法保留，自述曾可能计入参考估计；没有可核对的解题步骤，请先核对计量依据，再以实际作答验证。'}</p>}
        <p>迁移：{estimate?.transferVerified ? '已有独立验证记录' : '仍需独立新题验证'} · 保持：{estimate?.retentionVerified ? '已有间隔验证记录' : '仍需真实间隔复测'}</p>
      </section>
      <section aria-label="本点表面表现"><h4>这组题里，看到了什么</h4>{evidence.length ? <><p>本组 {evidence.length} 条记录：选择暂时不会 {selfReports} 次，跳过 {evidence.filter(row => row.status === 'skipped' || row.disposition === 'skip').length} 次，表达待复核 {evidence.filter(row => row.status === 'pending_review').length} 次。具体过程按原题核对。</p><details><summary>逐题核对本组 {evidence.length} 条记录</summary>{evidence.map(row => <article className="kr-evidence" key={row.id}><strong>{row.disposition === 'dont_know' ? '选择暂时不会' : row.status === 'pending_review' ? '表达待复核' : row.status === 'skipped' || row.disposition === 'skip' ? '已跳过' : row.correct ? '达到本题标准' : '本题需要核查'}</strong>
        <ObservedPerformance observation={report.observations?.find(item => item.responseId === row.id)} /><p>{row.gradingReason}</p><AnswerEvidenceView answer={row.answer} /><RetentionEvidenceSummary evidence={row.retentionEvidence}/>
        <p>{row.disposition !== 'answered' ? '未提交可核对的解题过程' : row.priorExposure ? '这道题曾经出现' : row.hintLevel ? '使用了' + row.hintLevel + '级提示' : '本次未使用提示'} · {Math.round(row.elapsedMs / 1000)} 秒</p>
        <DiagnosticEvidence studentId={report.studentId} responseId={row.id} /><EvidenceFeedbackForm kind="diagnostic" responseId={row.id} /></article>)}</details></> : <p>本组尚未留下这个点的作答。历史估计和综合题线索不代替本组实际测量。</p>}
        <DiagnosticEvidenceReferences key={point.id + ':history'} studentId={report.studentId} ids={historicalIds} title="计入估计的其他历史作答" />
      </section>
      {!!report.componentObservations?.some(row => row.atomId === point.id) && <details className="kr-component-details"><summary>核对综合题中的步骤线索</summary><ComponentObservations observations={report.componentObservations.filter(row => row.atomId === point.id)} studentId={report.studentId} busy={!canVerify} onVerify={report.status === 'completed' ? id => onVerify(undefined, id) : undefined} /></details>}
      <section aria-label="本点原因与验证"><h4>可能卡在哪里，以及怎样验证</h4>{hypotheses.length ? hypotheses.map(hypothesis => <article className="kr-hypothesis" key={hypothesis.id}><span className="studio-badge">{hypothesisLabels[hypothesis.status]}</span><h5>{hypothesis.title}</h5><p>{hypothesis.observation}</p><p>{hypothesis.explanation}</p>
        <p>支持方向 {hypothesis.supportingEvidenceIds.length} 条 · 反证 {hypothesis.counterEvidenceIds.length} 条。条数不等于独立题族数。</p>
        <details><summary>核对条件、其他解释和原始依据</summary><p>{hypothesis.nextAction}</p>{hypothesis.verification && <dl className="diagnostic-verification"><dt>哪些表现支持继续核查</dt><dd>{hypothesis.verification.supportCondition}</dd><dt>哪些表现构成反证</dt><dd>{hypothesis.verification.counterCondition}</dd><dt>哪些情况仍然不能下结论</dt><dd>{hypothesis.verification.undecidedCondition}</dd></dl>}
          <ul>{hypothesis.alternatives.map((alternative, index) => <li key={index}>{alternative}</li>)}</ul>
          <DiagnosticEvidenceReferences studentId={report.studentId} ids={hypothesis.supportingEvidenceIds} title="支持方向的依据" /><DiagnosticEvidenceReferences studentId={report.studentId} ids={hypothesis.counterEvidenceIds} title="需要同时核对的反证" /><DiagnosticEvidenceReferences studentId={report.studentId} ids={hypothesis.reportedEvidenceIds ?? []} title="孩子报告暂时不会" />
          {!!hypothesis.probeAtomIds.length && <p>需一起核查的基础：{hypothesis.probeAtomIds.map(id => points.find(row => row.id === id)?.name ?? '基础目标（当时名称待核对）').join('；')}。</p>}
        </details>
        {!!hypothesis.history.length && <details><summary>这条判断怎样变化 · {hypothesis.history.length} 条记录</summary><ol className="kr-cause-history">{hypothesis.history.map((row, index) => <li key={index}><strong>{hypothesisLabels[row.status as DiagnosticHypothesis['status']] ?? '历史判断'}</strong><p>{row.reason}</p><time>{Number.isFinite(Date.parse(row.at)) ? new Date(row.at).toLocaleString('zh-CN') : '时间待核对'}</time></li>)}</ol></details>}
        {hypothesis.cause === 'retention_gap' ? <p>保持情况通过指导计划中的真实间隔复测验证，当天换题不能代替间隔。</p> : !['resolved', 'contradicted', 'withdrawn'].includes(hypothesis.status) && report.status === 'completed' && report.definitionContext?.origin !== 'unavailable' && <button className="studio-secondary" disabled={!canVerify} onClick={() => onVerify(hypothesis)}>做一组题验证原因 ↗</button>}
      </article>) : <p>这份报告没有为本点形成原因假设，不能据此判断没有问题。先补充可观察的独立作答。</p>}
        {analysisNeedsUpdate && <p>先完成报告依据核对，再开始验证。</p>}
        {!hypotheses.length && definition && report.status === 'completed' && report.definitionContext?.origin === 'started' && <button className="studio-secondary" disabled={!canVerify} onClick={() => onVerify(undefined, point.id)}>预览本点的独立题组 ↗</button>}
      </section>
      {report.controlledContrast?.atomId===point.id&&<ControlledContrastEvidence result={report.controlledContrast} studentId={report.studentId} atomId={point.id}/>}
      {!!controlledCauses.length&&<section aria-label="本点受控条件的原因观察"><h4>受控任务的支持与反证</h4>{controlledCauses.map(cause=><article className="kr-hypothesis" key={cause.id}><h5>{cause.cause==='language_condition_gap'?'文字条件需要单独核对':'相关条件的选择需要单独核对'}</h5><p>{({proposed:'独立配对仍不足，继续保留未知。',supported:'出现重复的任务差异，继续核查其他解释。',inconclusive:'支持与反证并存，暂不下结论。',contradicted:'已有独立配对形成反证。',resolved:'实际教学后的新独立配对形成反证，原原因已关闭。',reopened:'原关闭后的新独立配对再次出现差异，需要重新核查。'})[cause.status]}</p><p>支持方向 {cause.supportingUnits} 组 · 反证 {cause.counterUnits} 组。两侧共同形成一份原因观察，不计入普通掌握或保持样本。</p><DiagnosticEvidenceReferences studentId={report.studentId} ids={cause.supportingEvidenceIds} title="受控差异的原作答"/><DiagnosticEvidenceReferences studentId={report.studentId} ids={cause.counterEvidenceIds} title="受控反证的原作答"/><ControlledGuidancePanel ownerId={ownerId} report={report} cause={cause}/><details><summary>核对判断变化与实际依据</summary><ol className="kr-cause-history">{cause.history.map((row,index)=><li key={index}><p>{row.reason}</p><time>{new Date(row.at).toLocaleString('zh-CN')}</time></li>)}</ol></details></article>)}</section>}
      <ControlledContrastPlanner ownerId={ownerId} studentId={report.studentId} subject={report.subject} atomId={point.id} disabled={busy||analysisNeedsUpdate}/>
      <ReportPlanPath ownerId={ownerId} report={report} atomId={point.id} plans={plans} currentPlan={currentPlan} read={planRead} onRetry={onRetryPlans} onOpenPlan={onOpenPlan} onAccessLost={onAccessLost} />
    </div></div>}
  </section>;
}
