'use client';
import * as React from 'react';
import type { DiagnosticReport, DiagnosticReportLinks, DiagnosticReportOrigin, ReportAttemptComparison } from '@study-agent/contracts';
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

const reasons: Record<ReportAttemptComparison['reason'], string> = {
  matched: '仅配对同一已学范围、知识定义、测量维度、难度和评分规则下的无提示独立新题。题量不同时按提交先后取相同数量。',
  target: '两组没有共同的实际核查目标。先修题不能替代目标本身。',
  definition: '知识定义已变化或缺少版本记录。',
  scope: '已学范围不同，或缺少当时的范围记录。',
  version: '测量或题族规则版本不同，或旧记录缺少版本。',
  independence: '至少一组缺少可核实的无提示、未见过且已评分的独立作答。',
  difficulty: '没有可按相同难度、维度和评分规则配对的新题。',
};

function ReportComparison({ value }: { value: ReportAttemptComparison }) {
  return <section className="studio-report-scope" aria-label="原报告与本次核查对照">
    <h3>{value.targetName} · 两次作答</h3>
    <p>{value.reason !== 'matched' && '暂不比较。'}{reasons[value.reason]}</p>
    {([['来源报告', value.sourceVersion, value.source], ['本次核查', value.currentVersion, value.current]] as const).map(([label, version, row]) =>
      <p key={label}><strong>{label} · 版本 {version}</strong><br/>
        共 {row.total} 题，独立新题 {row.independent}，使用提示 {row.helped}，跳过 {row.skipped}，不知道 {row.unsure}，已接触 {row.exposed}。
        {row.paired > 0 && <b>配对 {row.paired} 题，其中全对 {row.correct} 题。</b>}
      </p>)}
    <p>帮助和接触记录可能重叠。累计估计包含此前作答，不能相减推断进步。是否保持还需间隔后用新题核查。</p>
  </section>;
}

export function ReportLinks({ report, onAccessLost }: { report: DiagnosticReport; onAccessLost: () => void }) {
  const { sessionId, subject, studentId } = report;
  const [rows, setRows] = React.useState<DiagnosticReportLinks['followUps']>([]);
  const [comparison, setComparison] = React.useState<ReportAttemptComparison>();
  const [failed, setFailed] = React.useState(false);
  const [retry, refresh] = React.useReducer(value => value + 1, 0);
  const lost = React.useRef(onAccessLost);
  lost.current = onAccessLost;
  React.useEffect(() => {
    const controller = new AbortController(), { signal } = controller;
    setFailed(false); setRows([]); setComparison(undefined);
    void apiRequest<DiagnosticReportLinks>('/diagnostics/sessions/' + encodeURIComponent(sessionId) + '/report-links', { signal }).then(data => {
      if (signal.aborted) return;
      if (data.studentId !== studentId || data.sessionId !== sessionId || data.subject !== subject) return lost.current();
      setRows(data.followUps);
      setComparison(data.comparison?.currentVersion === report.version ? data.comparison : undefined);
    }).catch(error => {
      if (signal.aborted) return;
      if (error instanceof ApiRequestError && [401, 403, 404].includes(error.status)) return lost.current();
      setFailed(true);
    });
    function restore(event: PageTransitionEvent) { if (event.persisted) refresh(); }
    window.addEventListener('pageshow', restore);
    return () => { controller.abort(); window.removeEventListener('pageshow', restore); };
  }, [sessionId, studentId, subject, retry, report.version]);
  if (failed) return <button className="studio-secondary" onClick={refresh}>重新读取后续核查</button>;
  return <>
    {comparison && <ReportComparison value={comparison} />}
    {rows.length > 0 && <section aria-label="后续核查" className="studio-report-scope">
    <h3>后续核查</h3>
    <p>以下记录单独保存。完成题组只表示已经交卷，掌握情况请看各次报告。</p>
    {rows.map(row => {
      const done = row.status === 'completed';
      const href = (done ? '/studio/reports?' : '/studio/assessment?') + new URLSearchParams({ session: row.sessionId, studentId, subject });
      return <p key={row.sessionId}>版本 {row.origin.version} · {row.targetName} · {new Date(row.startedAt).toLocaleString('zh-CN')} ·
        {done ? '已完成' : row.status === 'paused' ? '已暂停' : '进行中'}{' '}
        <a className="studio-secondary" href={href}>{done ? '查看核查结果' : '继续原核查'}</a></p>;
    })}
    </section>}
  </>;
}
