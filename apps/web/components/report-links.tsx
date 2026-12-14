'use client';
import * as React from 'react';
import type { DiagnosticReport, DiagnosticReportLinks, DiagnosticReportOrigin } from '@study-agent/contracts';
import { ApiRequestError, apiRequest } from '../lib/api';

export function SourceReportLink({ origin, report }: { origin: DiagnosticReportOrigin; report: DiagnosticReport }) {
  const params = new URLSearchParams({ session: origin.sessionId, studentId: report.studentId, subject: report.subject,
    reportAtom: origin.atomId, reportVersion: String(origin.version) });
  const href = '/studio/reports?' + params;
  return <section aria-label="本组核查来源" className="studio-report-scope">
    <p>本组从报告版本 {origin.version} 发起。核查结果单独保存，原报告的判断保留。</p>
    {origin.itemId && <a className="studio-secondary" href={href + '&item=' + encodeURIComponent(origin.itemId)}>回看来源报告原题</a>}
    <a className="studio-secondary" href={href}>查看发起时的报告版本</a>
  </section>;
}

export function ReportLinks({ report, onAccessLost }: { report: DiagnosticReport; onAccessLost: () => void }) {
  const { sessionId, subject, studentId } = report;
  const [rows, setRows] = React.useState<DiagnosticReportLinks['followUps']>([]);
  const [failed, setFailed] = React.useState(false);
  const [retry, refresh] = React.useReducer(value => value + 1, 0);
  const lost = React.useRef(onAccessLost);
  lost.current = onAccessLost;
  React.useEffect(() => {
    const controller = new AbortController(), { signal } = controller;
    setFailed(false); setRows([]);
    void apiRequest<DiagnosticReportLinks>('/diagnostics/sessions/' + encodeURIComponent(sessionId) + '/report-links', { signal }).then(data => {
      if (signal.aborted) return;
      if (data.studentId !== studentId || data.sessionId !== sessionId || data.subject !== subject) return lost.current();
      setRows(data.followUps);
    }).catch(error => {
      if (signal.aborted) return;
      if (error instanceof ApiRequestError && [401, 403, 404].includes(error.status)) return lost.current();
      setFailed(true);
    });
    function restore(event: PageTransitionEvent) { if (event.persisted) refresh(); }
    window.addEventListener('pageshow', restore);
    return () => { controller.abort(); window.removeEventListener('pageshow', restore); };
  }, [sessionId, studentId, subject, retry]);
  if (failed) return <button className="studio-secondary" onClick={refresh}>重新读取后续核查</button>;
  if (!rows.length) return null;
  return <section aria-label="后续核查" className="studio-report-scope">
    <h3>后续核查</h3>
    <p>以下记录单独保存。完成题组只表示已经交卷，掌握情况请看各次报告。</p>
    {rows.map(row => {
      const done = row.status === 'completed';
      const href = (done ? '/studio/reports?' : '/studio/assessment?') + new URLSearchParams({ session: row.sessionId, studentId, subject });
      return <p key={row.sessionId}>版本 {row.origin.version} · {row.targetName} · {new Date(row.startedAt).toLocaleString('zh-CN')} ·
        {done ? '已完成' : row.status === 'paused' ? '已暂停' : '进行中'}{' '}
        <a className="studio-secondary" href={href}>{done ? '查看核查结果' : '继续原核查'}</a></p>;
    })}
  </section>;
}
