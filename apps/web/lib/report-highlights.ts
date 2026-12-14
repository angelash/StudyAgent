import type { DiagnosticReport, DiagnosticResponse } from '@study-agent/contracts';

function independentlyScored(row: DiagnosticResponse) {
  return row.disposition === 'answered' && row.status === 'scored' && row.score !== null &&
    row.priorExposure === false && row.hintLevel === 0 && !row.evidencePurpose;
}

export function attemptLabel(row: DiagnosticResponse) {
  if (row.disposition === 'skip') return '跳过';
  if (row.disposition === 'dont_know') return '暂时不会';
  if (row.status === 'pending_review' || row.score === null) return '待复核';
  const condition = row.evidencePurpose ? '成对观察' : row.hintLevel ? '用过提示' :
    row.priorExposure ? '已见过' : independentlyScored(row) ? '独立新题' : '已评分';
  return condition + ' · ' + (row.score === 1 ? '答对' : row.score === 0 ? '答错' : '部分得分');
}

export function reportHighlights(report: DiagnosticReport) {
  const rows = report.evidence.filter(row => row.studentId === report.studentId && row.sessionId === report.sessionId);
  const controlled = !!report.controlledContrast || rows.some(row => row.evidencePurpose === 'controlled_cause_observation');
  const independent = controlled ? [] : rows.filter(independentlyScored);
  const correct = independent.filter(row => row.score === 1).length;
  const priority = independent.find(row => row.score! < 1) ??
    rows.find(row => row.disposition === 'answered' && (row.status === 'pending_review' || row.score !== 1)) ??
    rows.find(row => row.disposition === 'answered' && row.hintLevel > 0) ??
    rows.find(row => row.disposition === 'dont_know') ?? rows.find(row => row.disposition === 'skip') ?? rows[0];
  const counts = new Map<string, number>();
  for (const row of independent) counts.set(row.atomId, (counts.get(row.atomId) ?? 0) + 1);
  const sizes = Array.from(counts.values());
  const spread = sizes.length > 1 ? (Math.min(...sizes) === Math.max(...sizes) ? '每个点各 ' + sizes[0] + ' 题'
    : '每个点 ' + Math.min(...sizes) + ' 至 ' + Math.max(...sizes) + ' 题') : '';
  const prefix = report.status === 'aborted' ? '本组提前结束，只看已提交部分。' : '';
  const main = !rows.length ? '本次没有已提交的作答，暂时无法判断。'
    : controlled ? '本组用于对照不同条件下的表现，不能据此判断掌握情况。'
    : independent.length ? '这次独立作答 ' + independent.length + ' 道新题，答对 ' + correct + ' 道。'
    : '本次没有可核对的独立新题得分。';
  const details = [
    spread && '涉及 ' + sizes.length + ' 个知识点，' + spread,
    ...([['使用提示', rows.filter(row => row.hintLevel > 0).length],
      ['已见过', rows.filter(row => row.priorExposure).length],
      ['跳过', rows.filter(row => row.disposition === 'skip').length],
      ['暂时不会', rows.filter(row => row.disposition === 'dont_know').length],
      ['待复核', rows.filter(row => row.status === 'pending_review').length]] as const)
      .filter(([,n]) => n > 0).map(([label,n]) => label + ' ' + n + ' 题')
  ].filter(Boolean).join('，');
  return { title: prefix + main, rows, priority, details: details ? details + '。' : '',
    next: !rows.length ? '从已学范围重新选择一组题。' : controlled ? '回看原作答，核对两种条件下的差异。' :
      !independent.length ? '先回看原题和作答记录，再安排独立新题。' :
      correct < independent.length ? '先回看没答对的题，找出从哪一步开始不确定。' :
      '这次表现还需要隔一段时间，再用新题确认。' };
}
