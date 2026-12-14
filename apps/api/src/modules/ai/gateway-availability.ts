import { ServiceUnavailableException } from '@nestjs/common';

export type GatewayFailure = 'client' | 'model' | 'rate' | 'timeout' | 'upstream' | 'invalid-output';
type State = 'disabled' | 'unknown' | 'blocked' | 'rate-limited' | 'unavailable' | 'ready';
type Sample = { at: number; until: number; state: State };
const freshness = 300_000;

export function retryDelay(value: string | null, now = Date.now()) {
  if (!value) return 30_000;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 86_400_000) : 30_000;
}

// Observations are local to this service process. Reading the status never sends a model request.
export class GatewayAvailability {
  private recent?: Sample;
  private readonly blocked = new Map<string, number>();
  constructor(private readonly now = Date.now) {}
  private prune() {
    const at = this.now();
    for (const [id, until] of this.blocked) if (at >= until) this.blocked.delete(id);
    if (this.recent && at >= this.recent.until) this.recent = undefined;
  }
  status(enabled: boolean, apiConfigured: boolean) {
    this.prune();
    return {
      gateway: (enabled ? this.recent?.state ?? 'unknown' : 'disabled') as State,
      checkedAt: enabled && this.recent ? new Date(this.recent.at).toISOString() : null,
      blockedModels: enabled ? [...this.blocked.keys()] : [], apiConfigured,
    };
  }
  assertAllowed(model: string) {
    this.prune();
    if (this.recent?.state === 'blocked') throw new ServiceUnavailableException('小九网关授权受阻，请核对客户端授权后稍后再试');
    if (this.blocked.has(model)) throw new ServiceUnavailableException('当前模型未获授权，请改选其他模型');
    if (this.recent?.state === 'rate-limited') throw new ServiceUnavailableException('模型服务限流，请稍后再试');
  }
  record(model: string, failure?: GatewayFailure, waitMs = 30_000) {
    this.prune();
    const at = this.now();
    if (failure === 'model') { this.blocked.set(model, at + freshness); return; }
    // A slower successful response cannot override a newer refusal on this connection.
    if (this.recent?.state === 'blocked' || (this.recent?.state === 'rate-limited' && failure !== 'client')) return;
    const state = failure === 'client' ? 'blocked' : failure === 'rate' ? 'rate-limited' : failure ? 'unavailable' : 'ready';
    this.recent = { at, state, until: at + (failure === 'rate' ? waitMs : freshness) };
  }
}
