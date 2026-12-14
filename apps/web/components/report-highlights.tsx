'use client';
import * as React from 'react';
import type { DiagnosticReport } from '@study-agent/contracts';
import { attemptLabel, reportHighlights } from '../lib/report-highlights';
import { DiagnosticEvidence } from './diagnostic-evidence';
import './report-highlights.css';

export function ReportHighlights({ report, onStart }: { report: DiagnosticReport; onStart: () => void }) {
  const { title, details, next, priority, rows } = reportHighlights(report);
  const names = new Map(report.estimates.map(row => [row.atomId, row.atomName]));
  const canCheckPlan = report.status === 'completed' && !!(names.size || report.definitionContext?.atoms.length);
  const planId = 'report-plan-' + report.sessionId;
  return <section className="report-highlights" aria-label="本次结论与依据">
    <h2>从知识点看清下一步。</h2>
    <p className="report-highlight-title">{title}</p>
    <p>{details}{next}</p>
    {priority ? <>
      <div className="report-highlight-action">
        <DiagnosticEvidence studentId={report.studentId} responseId={priority.id} label="回看原题与评分依据" />
      </div>
      <div className="report-highlight-links">
        <details>
          <summary>本次逐题依据 · {rows.length} 题</summary>
          <p>按本次作答记录逐题核对。下方的知识点估计还会参考此前证据。</p>
          {rows.map((row,index) => <DiagnosticEvidence key={row.id} studentId={report.studentId} responseId={row.id}
            label={'第 ' + (index + 1) + ' 题 · ' + (names.get(row.atomId) ?? '本组题目') + ' · ' + attemptLabel(row)} />)}
        </details>
        {canCheckPlan && <button type="button" aria-controls={planId} onClick={() => {
          const section = document.getElementById(planId);
          section?.focus({ preventScroll:true }); section?.scrollIntoView({ block:'start' });
        }}>查看本点复测安排</button>}
      </div>
    </> : <button type="button" className="studio-primary" onClick={onStart}>返回学习进度</button>}
  </section>;
}
