import { describe, expect, it } from 'vitest';
import type { DiagnosticReport, DiagnosticResponse } from '@study-agent/contracts';
import { attemptLabel, reportHighlights } from '../../../web/lib/report-highlights';

function row(id: string, patch: Partial<DiagnosticResponse> = {}) {
  return { id, sessionId: 'current', studentId: 'learner', atomId: 'a', priorExposure: false, hintLevel: 0,
    disposition: 'answered', status: 'scored', score: 1, ...patch } as DiagnosticResponse;
}
function summarize(evidence: DiagnosticResponse[], patch: Partial<DiagnosticReport> = {}) {
  return reportHighlights({ sessionId:'current', studentId:'learner', status:'completed', evidence, ...patch } as DiagnosticReport);
}

describe('one-session report highlights', () => {
  it('limits the conclusion to current independent attempts and describes sparse coverage', () => {
    const rows = Array.from({ length: 6 }, (_, i) => row(String(i), { atomId: String(i % 3) }));
    const summary = summarize(rows);
    expect(summary.title).toContain('独立作答 6 道新题，答对 6 道');
    expect(summary.details).toContain('每个点各 2 题');
    expect(summary.next).toContain('隔一段时间');
    expect(summary.title).not.toContain('掌握');
  });
  it('prioritizes an independent error and keeps prompts, repeats, skips and pending grades out of the result', () => {
    const evidence = [row('hint', { hintLevel: 1 }), row('skip', { disposition:'skip', status:'skipped', score:null }),
      row('self', { disposition:'dont_know', score:0 }), row('seen', { priorExposure:true }), row('pending', { status:'pending_review', score:null }),
      row('other', { studentId:'other' }), row('past', { sessionId:'past' }), row('wrong', { score:0 }), row('right')];
    const summary = summarize(evidence);
    expect(summary.priority.id).toBe('wrong');
    expect(summary.rows).toHaveLength(7);
    expect(summary.title).toContain('独立作答 2 道新题，答对 1 道');
    for (const label of ['使用提示', '跳过', '暂时不会', '已见过', '待复核']) expect(summary.details).toContain(label + ' 1 题');
    expect(attemptLabel(evidence[2])).toBe('暂时不会');
  });
  it('makes no mastery claim on incomplete, controlled or unverifiable historical work', () => {
    expect(summarize([], {status:'aborted'}).title).toContain('提前结束');
    expect(summarize([]).priority).toBeUndefined();
    expect(summarize([row('pair', { evidencePurpose:'controlled_cause_observation' })]).title).toContain('对照不同条件');
    expect(summarize([row('legacy', { priorExposure:undefined })]).title).toContain('没有可核对的独立新题得分');
  });
});
