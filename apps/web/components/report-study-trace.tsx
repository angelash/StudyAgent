'use client';

import { useState } from 'react';
import type { DiagnosticHypothesis, DiagnosticReport, KnowledgeAtom, LearningScope, StudyTraceNode } from '@study-agent/contracts';
import { DiagnosticEvidenceReferences } from './diagnostic-evidence';
import { TeachingGuide } from './teaching-guide';
import { KnowledgeNodeGraph, type KnowledgeGraphNode } from './knowledge-node-graph';
import './report-study-trace.css';

const actionableCauses = new Set(['proposed', 'testing', 'supported', 'inconclusive', 'monitoring', 'reopened']);

export function ReportStudyTrace({ report, studyNodes, root, curriculum, scope, canAct, lessonHref, onPreview }: {
  report: DiagnosticReport; studyNodes: StudyTraceNode[]; root: StudyTraceNode; curriculum: KnowledgeAtom[];
  scope: LearningScope | null; canAct: boolean; lessonHref?: (node: StudyTraceNode) => string | undefined;
  onPreview: (hypothesis: DiagnosticHypothesis | undefined, atomId: string, returnAtomId: string) => void;
}) {
  const [selected, setSelected] = useState(root.id);
  const nodes = new Map(studyNodes.map(node => [node.id, node]));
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
  const expandable = new Set([root.id, ...root.prerequisiteIds]);
  const nearby = new Set([...expandable, ...root.prerequisiteIds.flatMap(id => nodes.get(id)?.prerequisiteIds ?? [])]);
  const graphNodes = Array.from(nearby, (id): KnowledgeGraphNode => {
    const item = nodes.get(id);
    if (!item) return { id, name: '前置知识点', status: 'missing', prerequisiteIds: [] };
    const status = item.basis === 'assessment' ? estimates.get(id)?.status ?? 'unknown' : 'unknown';
    return { id, name: item.name, status, prerequisiteIds: expandable.has(id) ? item.prerequisiteIds : [] };
  });

  return <section className="rst-panel" aria-label="知识溯源与补学">
    <h4>从这里继续</h4>
    <div className="rst-layout">
      <div className="rst-map">
        <p>先修关系</p>
        <KnowledgeNodeGraph nodes={graphNodes} selected={node.id} label="当前点与前置知识" onSelect={setSelected} />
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
