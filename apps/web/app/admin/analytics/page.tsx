'use client';

import * as React from 'react';
import Link from 'next/link';
import { apiRequest, getAuthToken } from '../../../lib/api';
import { useSessionUser } from '../../../lib/session-user';
import type { OperationsOverview } from '@study-agent/contracts';
import { RuntimeCapabilities } from './runtime-capabilities';
import { AssistantReplyReviews } from './reply-reviews';


type AnalyticsOverview = {
  studentCount: number;
  activeParentCount: number;
  textbookVolumeCount: number;
  knowledgePointCount: number;
  publishedQuestionCount: number;
  completedAssessmentCount: number;
  completedMissionCount: number;
  activeStudyPlanCount: number;
  aiInsightCount: number;
};

type AIQualityOverview = {
  totalInsightCount: number;
  sourceBreakdown: {
    assessment: number;
    hint: number;
    assistant: number;
  };
  confidenceBreakdown: {
    low: number;
    medium: number;
    high: number;
  };
  reviewRequiredCount: number;
  searchBackedAssistantCount: number;
  searchBackedAssistantRate: number;
  recentInsights: Array<{
    id: string;
    sourceType: 'assessment' | 'hint' | 'assistant';
    studentId: string | null;
    summary: string;
    confidenceLevel: 'low' | 'medium' | 'high';
    reviewRequired: boolean;
    searchResultCount: number;
    createdAt: string;
  }>;
};

const panelStyle: React.CSSProperties = {
  padding: 20,
  borderRadius: 12,
  background: '#fff',
  border: '1px solid #e9ecf1',
};

function getConfidenceStyle(level: AIQualityOverview['recentInsights'][number]['confidenceLevel']) {
  switch (level) {
    case 'high':
      return { background: '#dcfce7', color: '#166534' };
    case 'medium':
      return { background: '#fef3c7', color: '#92400e' };
    case 'low':
    default:
      return { background: '#fee2e2', color: '#b91c1c' };
  }
}

function getSourceLabel(sourceType: AIQualityOverview['recentInsights'][number]['sourceType']) {
  switch (sourceType) {
    case 'assessment':
      return '评估分析';
    case 'hint':
      return '提示生成';
    case 'assistant':
    default:
      return '助教对话';
  }
}

export default function AdminAnalyticsPage() {
  const identity=useSessionUser();
  const [overview, setOverview] = React.useState<AnalyticsOverview | null>(null);
  const [aiQuality, setAiQuality] = React.useState<AIQualityOverview | null>(null);
  const [operations, setOperations] = React.useState<OperationsOverview | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [loadedFor, setLoadedFor] = React.useState<string | null>(null);
  const pending = React.useRef<AbortController | null>(null);

  async function loadData() {
    pending.current?.abort();
    const controller = new AbortController(); pending.current = controller;
    try {
      setError(null);
      setLoading(true);
      setLoadedFor(null); setOverview(null); setAiQuality(null); setOperations(null);
      const currentUser = identity;
      if (!currentUser) {
        return;
      }

      if (currentUser.role !== 'admin') {
        setError('当前账号不是管理员，无法查看运营看板。');
        setLoading(false);
        return;
      }

      const [overviewResult, aiQualityResult, operationsResult] = await Promise.all([
        apiRequest<AnalyticsOverview>('/admin/analytics/overview', { signal: controller.signal }, getAuthToken()),
        apiRequest<AIQualityOverview>('/admin/analytics/ai-quality', { signal: controller.signal }, getAuthToken()),
        apiRequest<OperationsOverview>('/admin/operations', { signal: controller.signal }, getAuthToken()),
      ]);
      if (controller.signal.aborted) return;
      setOverview(overviewResult);
      setAiQuality(aiQualityResult);
      setOperations(operationsResult);
      setLoadedFor(currentUser.id);
    } catch (caught) {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : '运营看板加载失败');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  React.useEffect(() => {
    void loadData();
    return () => { pending.current?.abort(); };
  }, [identity?.id,identity?.role]);

  const current = identity?.role === 'admin' && loadedFor === identity.id;

  return (
    <main style={{ padding: 'clamp(16px, 4vw, 40px)', maxWidth: 1180, minWidth: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap', alignItems: 'center' }}>
        <div>
          <h1>运营分析</h1>
          <p style={{ color: '#475569', lineHeight: 1.7 }}>
            查看内容供给、训练记录与 AI 质量；统计口径按各指标说明。
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button
            onClick={() => void loadData()}
            style={{ border: 'none', borderRadius: 12, padding: '10px 14px', background: '#4c6696', color: '#fff' }}
          >
            刷新指标
          </button>
        </div>
      </div>

      {error ? (
        <section style={{ ...panelStyle, marginTop: 24, color: '#b91c1c', background: '#fef2f2', borderColor: '#fecaca' }}>
          {error}
        </section>
      ) : null}

      {loading ? (
        <section style={{ ...panelStyle, marginTop: 24, color: '#475569' }}>正在读取运营指标...</section>
      ) : null}

      {overview && current ? (
        <section style={{ marginTop: 24, display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
          {[
            { label: '学生数', value: overview.studentCount },
            { label: '活跃家长', value: overview.activeParentCount },
            { label: '教材册次', value: overview.textbookVolumeCount },
            { label: '原子知识点', value: overview.knowledgePointCount },
            { label: '已发布题目', value: overview.publishedQuestionCount },
            { label: '完成评估', value: overview.completedAssessmentCount },
            { label: '完成训练活动', value: overview.completedMissionCount },
            { label: '进行中指导计划', value: overview.activeStudyPlanCount },
            { label: 'AI 洞察总数', value: overview.aiInsightCount },
          ].map((item) => (
            <div key={item.label} style={panelStyle}>
              <div style={{ fontSize: 12, color: '#64748b' }}>{item.label}</div>
              <div style={{ marginTop: 8, fontSize: 28, fontWeight: 700 }}>{item.value}</div>
            </div>
          ))}
        </section>
      ) : null}

      {operations && current ? (
        <section style={{ ...panelStyle, marginTop: 24 }} aria-label="运行与待办监控">
          <h2 style={{ marginTop: 0 }}>运行与待办</h2>
          <p style={{ color: '#475569', lineHeight: 1.7 }}>
            学习与队列来自当前存储；请求统计从本进程启动累计。更新于 {new Date(operations.at).toLocaleString('zh-CN')}。
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
            {[
              { label: '等待量规复核', value: operations.learning.pendingRubrics },
              { label: '待处理学习反馈', value: operations.learning.feedbackAwaitingReview },
              { label: '到期复测', value: operations.learning.dueReviews },
              { label: '排队 / 待重试任务', value: operations.tasks.counts.queued + operations.tasks.counts.retry_wait },
              { label: '任务运行中', value: operations.tasks.counts.running },
              { label: '失败任务', value: operations.tasks.counts.failed },
              { label: '请求 / 服务错误', value: `${operations.requests.total} / ${operations.requests.serverErrors}` },
              { label: '限流拒绝', value: operations.rateLimits.rejected },
            ].map(item => <div key={item.label} style={{ borderRadius: 12, padding: 14, background: '#f8fafc' }}>
              <div style={{ color: '#475569', fontSize: 13 }}>{item.label}</div>
              <div style={{ fontSize: 25, fontWeight: 700, marginTop: 7 }}>{item.value}</div>
            </div>)}
          </div>
          <p style={{ color: '#475569', lineHeight: 1.8, overflowWrap: 'anywhere' }}>
            存储：{operations.storage.driver} · {operations.storage.durable ? '持久化已启用' : '隔离测试模式'}<br />
            可用容量：{operations.storage.capacity.state === 'available' ? `${(operations.storage.capacity.availableBytes / 1024 ** 3).toFixed(1)} GB` : '暂不可读取'} · 进程内存：{Math.round(operations.runtime.memory.rss / 1024 ** 2)} MB<br />
            最早待办距今：{operations.tasks.pendingAgeSeconds} 秒 · 存储冲突：{operations.storage.counters?.conflicts ?? 0}
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
            <Link href="/admin/reviews">处理量规与反馈</Link><Link href="/admin/imports">查看导入任务</Link><Link href="/admin/curriculum">检查课程覆盖</Link>
          </div>
          {operations.tasks.generation?.length ? <details style={{ marginTop: 20 }}>
            <summary style={{ cursor: 'pointer', padding: '10px 0' }}>文本生成任务与排队时间</summary>
            <p style={{ fontSize: 13, color: '#64748b' }}>
              等待从任务可领取时算起，排队数包含待重试。重复领取统计当前代次的额外领取次数，实际模型请求以调用统计为准。
            </p>
            <ul style={{ paddingLeft: 20, display: 'grid', gap: 12 }}>
              {operations.tasks.generation.map(queue => <li key={queue.kind} style={{ lineHeight: 1.6 }}>
                <strong>{queue.label}</strong> · 排队 {queue.pending} · 运行 {queue.running} · 完成 {queue.succeeded} · 失败 {queue.failed}<br />
                最长等待 {queue.readySince ? Math.max(0, Math.floor((Date.parse(operations.at) - Date.parse(queue.readySince)) / 1000)) : 0} 秒
                · 人工重试 {queue.manualRetries} · 重复领取 {queue.repeatClaims}
              </li>)}
            </ul>
          </details> : null}
          <details style={{ marginTop: 20 }}>
            <summary style={{ cursor: 'pointer', padding: '10px 0' }}>请求延迟明细</summary>
            <p style={{ fontSize: 13, color: '#64748b' }}>p95显示直方图区间上限；超过10秒单独提示。仅保存路由模板和汇总计数。</p>
            <ul style={{ paddingLeft: 20, display: 'grid', gap: 12 }}>
              {operations.requests.routes.slice(0, 30).map(row => <li key={`${row.method}-${row.route}-${row.statusClass}`} style={{ overflowWrap: 'anywhere', lineHeight: 1.6 }}>
                <code>{row.method} {row.route}</code><br />
                {row.statusClass}类 · {row.count}次 · p95 {row.p95UpperMs === null ? '超过10秒' : `≤ ${row.p95UpperMs}ms`} · 最长 {row.maxMs}ms
              </li>)}
            </ul>
          </details>
        </section>
      ) : null}

      {identity?.role === 'admin' && <React.Fragment key={identity.id}>
        <RuntimeCapabilities ownerId={identity.id} />
        <AssistantReplyReviews ownerId={identity.id} />
      </React.Fragment>}

      {aiQuality && current ? (
        <section style={{ marginTop: 28, display: 'grid', gap: 20 }}>
          <div style={panelStyle}>
            <h2 style={{ marginTop: 0 }}>AI 质量概览</h2>
            <div style={{ display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', marginTop: 16 }}>
              {[
                { label: '评估分析洞察', value: aiQuality.sourceBreakdown.assessment },
                { label: '提示生成洞察', value: aiQuality.sourceBreakdown.hint },
                { label: '助教对话洞察', value: aiQuality.sourceBreakdown.assistant },
                { label: '需人工复核', value: aiQuality.reviewRequiredCount },
                { label: '历史检索记录', value: aiQuality.searchBackedAssistantCount },
              ].map((item) => (
                <div key={item.label} style={{ padding: 14, borderRadius: 12, background: '#f8fafc', border: '1px solid #e9ecf1' }}>
                  <div style={{ fontSize: 12, color: '#64748b' }}>{item.label}</div>
                  <div style={{ marginTop: 8, fontSize: 24, fontWeight: 700 }}>{item.value}</div>
                </div>
              ))}
            </div>

            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', marginTop: 20 }}>
              <div style={{ padding: 16, borderRadius: 12, border: '1px solid #e9ecf1' }}>
                <div style={{ fontWeight: 700 }}>置信度分布</div>
                <div style={{ marginTop: 10, color: '#475569', lineHeight: 1.8 }}>
                  高置信：{aiQuality.confidenceBreakdown.high}
                  <br />
                  中置信：{aiQuality.confidenceBreakdown.medium}
                  <br />
                  低置信：{aiQuality.confidenceBreakdown.low}
                </div>
              </div>
              <div style={{ padding: 16, borderRadius: 12, border: '1px solid #e9ecf1' }}>
                <div style={{ fontWeight: 700 }}>当前判断</div>
                <div style={{ marginTop: 10, color: '#475569', lineHeight: 1.8 }}>
                  {aiQuality.totalInsightCount === 0
                    ? '当前还没有形成足够的 AI 洞察数据，建议先完成几轮真实评估、提示和助教交互。'
                    : '这些记录包含模型输出与规则指导，仍需按作答证据逐项复核。检索次数和模型自述置信度不能证明教学质量；助教依据当前题目、草稿、报告与计划提供帮助。'}
                </div>
              </div>
            </div>
          </div>

          <div style={panelStyle}>
            <h2 style={{ marginTop: 0 }}>最近 AI 洞察</h2>
            <div style={{ display: 'grid', gap: 12, marginTop: 16 }}>
              {aiQuality.recentInsights.length > 0 ? (
                aiQuality.recentInsights.map((insight) => (
                  <div
                    key={insight.id}
                    style={{ padding: 16, borderRadius: 12, background: '#f8fafc', border: '1px solid #e9ecf1', display: 'grid', gap: 10 }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
                      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                        <strong>{getSourceLabel(insight.sourceType)}</strong>
                        <span style={{ ...getConfidenceStyle(insight.confidenceLevel), padding: '4px 8px', borderRadius: 999, fontSize: 12 }}>
                          {insight.confidenceLevel === 'high' ? '高置信' : insight.confidenceLevel === 'medium' ? '中置信' : '低置信'}
                        </span>
                        {insight.reviewRequired ? (
                          <span style={{ padding: '4px 8px', borderRadius: 999, fontSize: 12, background: '#fee2e2', color: '#b91c1c' }}>
                            需复核
                          </span>
                        ) : null}
                      </div>
                      <div style={{ color: '#64748b', fontSize: 12 }}>{new Date(insight.createdAt).toLocaleString('zh-CN')}</div>
                    </div>
                    <div style={{ color: '#0f172a', lineHeight: 1.7 }}>{insight.summary}</div>
                    <div style={{ color: '#475569', fontSize: 13 }}>
                      学生：{insight.studentId ?? '未绑定'} | 检索命中：{insight.searchResultCount} 条
                    </div>
                  </div>
                ))
              ) : (
                <div style={{ color: '#64748b' }}>当前还没有 AI 洞察记录。</div>
              )}
            </div>
          </div>
        </section>
      ) : null}
    </main>
  );
}
