'use client';

import { useState } from 'react';
import type { DiagnosticHypothesis, DiagnosticReport, KnowledgeAtom, LearningScope, StudyTraceNode } from '@study-agent/contracts';
import { DiagnosticEvidenceReferences } from './diagnostic-evidence';
import { TeachingGuide } from './teaching-guide';
import './report-study-trace.css';

const statusLabels = {
  unknown: '尚未测量', insufficient: '证据待补充', learning: '继续巩固', fragile: '还需验证', secure: '证据较稳定',
};
const actionableCauses = new Set(['proposed', 'testing', 'supported', 'inconclusive', 'monitoring', 'reopened']);

export function ReportStudyTrace({ report, root, curriculum, scope, canAct, lessonHref, onPreview }: {
  report: DiagnosticReport; root: StudyTraceNode; curriculum: KnowledgeAtom[];
  scope: LearningScope | null; canAct: boolean; lessonHref?: (node: StudyTraceNode) => string | undefined;
  onPreview: (hypothesis: DiagnosticHypothesis | undefined, atomId: string, returnAtomId: string) => void;
}) {
  const [selected, setSelected] = useState(root.id);
  const nodes = new Map(report.studyTrace?.map(node => [node.id, node]));
  const estimates = new Map(report.estimates.map(estimate => [estimate.atomId, estimate]));
  const node = nodes.get(selected) ?? root;
  const estimate = node.basis === 'assessment' ? estimates.get(node.id) : undefined;
  const hypothesis = report.hypotheses.find(row => row.cause === 'prerequisite_gap' && actionableCauses.has(row.status) &&
    (row.atomId === node.id || row.atomId === root.id && row.probeAtomIds.includes(node.id)));
  const scoped = scope?.studentId === report.studentId && scope.subject === report.subject;
  const canCheck = canAct && node.current && scoped && node.grade <= scope.grade &&
    (scope.learnedAtomIds.includes(node.id) || !!hypothesis && scope.learnedAtomIds.includes(hypothesis.atomId));
  const teaching = curriculum.find(atom => atom.id === node.id && atom.version === node.version && atom.teaching?.reviewStatus === 'approved')?.teaching;
  const courseHref = canAct && node.current ? lessonHref?.(node) : undefined;
  const evidenceIds = [...new Set([...report.evidence.filter(row => row.atomId === node.id).map(row => row.id), ...(estimate?.evidenceIds ?? [])])];
  const followUp = hypothesis && (node.id !== root.id || hypothesis.status !== 'supported' ||
    !scope?.learnedAtomIds.includes(node.id)) ? hypothesis : undefined;

  function branch(id: string, ancestors: string[], depth: number) {
    if (ancestors.includes(id)) return null;
    const item = nodes.get(id);
    if (!item) return <li key={id}><span className="rst-missing">前置定义待核对</span></li>;
    const status = item.basis === 'assessment' ? estimates.get(id)?.status ?? 'unknown' : 'unknown';
    return <li key={id}>
      <button type="button" aria-pressed={node.id === id} onClick={() => setSelected(id)}>
        <strong>{item.name}</strong><span data-state={status}>{statusLabels[status]}</span>
      </button>
      {depth > 0 && !!item.prerequisiteIds.length &&
        <ul>{item.prerequisiteIds.map(prerequisite => branch(prerequisite, [...ancestors, id], depth - 1))}</ul>}
    </li>;
  }

  return <section className="rst-panel" aria-label="知识溯源与补学">
    <h4>从这里继续</h4>
    <div className="rst-layout">
      <div className="rst-map">
        <p>知识溯源</p>
        <ul aria-label="当前点与前置知识">{branch(root.id, [], 2)}</ul>
        {!root.prerequisiteIds.length && <p className="rst-muted">本点没有已登记的直接先修。</p>}
      </div>
      <div key={node.id} className="rst-detail" aria-live="polite">
        <h5>{node.name}</h5>
        <p className="rst-muted">{node.grade} 年级{node.term === 'both' ? '' : node.term === 'upper' ? '上学期' : '下学期'} · {node.basis === 'assessment' ? '评测时定义' : '当前课程目录'}</p>
        <p>{estimate?.scoredCount ? `本报告纳入 ${estimate.scoredCount} 条评分记录，涉及 ${estimate.independentFamilies} 个独立题族。` :
          '本报告尚无这个点的独立测量证据。'}</p>
        {!node.current && <p>现行定义或发布资格有变化，请从当前课程核对目标。</p>}
        {node.id !== root.id && <p>它是需要核对的前置知识。先修关系只说明学习依赖，错因仍需作答验证。</p>}
        {hypothesis && <p>{hypothesis.observation}</p>}
        {courseHref && <a className="studio-secondary" href={courseHref}>打开对应课时 ↗</a>}
        {canAct && node.current && teaching && <TeachingGuide key={node.id} snapshot={{ atomVersion: node.version, teaching }} />}
        {canCheck && <button type="button" className="studio-primary"
          onClick={() => onPreview(followUp, node.id, root.id)}>
          {followUp ? '预览先修核查题' : '预览本点新题'} ↗
        </button>}
        {canAct && scoped && node.current && !canCheck && <p className="rst-muted">可在学习范围内确认这个知识点后安排核查。</p>}
        <DiagnosticEvidenceReferences studentId={report.studentId} ids={evidenceIds} title="回看本点作答依据" />
      </div>
    </div>
  </section>;
}
