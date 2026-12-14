'use client';
import * as React from 'react';
import type { AssistantHistoryMessage } from '@study-agent/contracts';

export const feedbackLabels = { incorrect: '内容有误', unsafe: '内容不安全', privacy: '涉及隐私' };
type Category = keyof typeof feedbackLabels;

export function reusableReply(message: AssistantHistoryMessage) {
  return !message.reviewStatus || message.reviewStatus === 'restored';
}

export function AssistantReplyFeedback({ disabled, onSubmit }: { disabled: boolean; onSubmit: (category: Category) => void }) {
  const [category, choose] = React.useState<Category | ''>('');
  const notice = React.useId();
  return <details className="assistant-reply-feedback">
    <summary>反馈这条回答</summary>
    <p id={notice}>提交后，这条回答会先隐藏。复核列表只显示这条回答、反馈类别和提交时间。回答中引用的文字也会显示。已发到小九桌面的内容会保留，后续项目提问会另开对话。</p>
    <label>反馈类别
      <select disabled={disabled} value={category} onChange={event => choose(event.target.value as Category)}>
        <option value="">请选择</option>
        {Object.entries(feedbackLabels).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </label>
    <button type="button" aria-describedby={notice} disabled={disabled || !category} onClick={() => category && onSubmit(category)}>提交反馈并隐藏回答</button>
  </details>;
}
