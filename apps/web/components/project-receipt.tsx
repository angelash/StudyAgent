import type { ProjectReceipt as Receipt } from '@study-agent/contracts';
import './project-receipt.css';

export function ProjectReceipt({ receipt, latest = false }: { receipt?: Receipt; latest?: boolean }) {
  if (!receipt) return null;
  const { sessionRef, turnRef, requestedModelId, runtimeModelId } = receipt;
  const changed = Boolean(requestedModelId && runtimeModelId && requestedModelId !== runtimeModelId);
  return <div className="sa-project-receipt" data-mismatch={changed}>
    <span>小九 · StudyAgent{latest ? ' · 最近一轮' : ''}</span>
    <strong>实际模型 {runtimeModelId || '尚未核实'}</strong>
    <small>请求 {requestedModelId || '跟随小九桌面'} · 会话尾号 {sessionRef} · 轮次尾号 {turnRef}</small>
    {changed && <small role="alert">实际运行型号与指定型号不一致，请核对小九会话。</small>}
  </div>;
}
