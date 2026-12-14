import type { GatewayFailure } from './gateway-availability';

export type ModelPurpose = 'assistant' | 'classroom' | 'course-chat' | 'structured' | 'blueprint' | 'lesson' | 'review' | 'check' | 'whiteboard';
type Failure = GatewayFailure | 'cancelled';
type Totals = {
  provider: 'api'|'gateway'; model: string; purpose: ModelPurpose; submitted: number; finished: number; succeeded: number;
  upstream: number; corrected: number; elapsedMs: number; peakMs: number; failures: Partial<Record<Failure, number>>;
  http: Record<string,number>;
};

/** Process totals only. This recorder accepts no request body, learner, path, credential or error text. */
export class GatewayUsage {
  private readonly startedAt = new Date().toISOString();
  private readonly entries = new Map<string, Totals>();

  begin(provider: Totals['provider'], model: string, purpose: ModelPurpose) {
    const key = JSON.stringify([provider, model, purpose]);
    const totals: Totals = this.entries.get(key) ?? { provider, model, purpose, submitted: 0, finished: 0,
      succeeded: 0, upstream: 0, corrected: 0, elapsedMs: 0, peakMs: 0, failures: {}, http: {} };
    this.entries.set(key, totals);
    totals.submitted++;
    const start = performance.now();
    let done = false;
    return {
      sent: () => { totals.upstream++; },
      response: (status: number) => { totals.http[status] = (totals.http[status] ?? 0) + 1; },
      correction: () => { totals.corrected++; },
      finish: (failure?: Failure) => {
        if (done) return;
        done = true;
        const elapsed = Math.round(performance.now()-start);
        totals.elapsedMs += elapsed;
        totals.peakMs = Math.max(totals.peakMs, elapsed);
        totals.finished++;
        if (failure) totals.failures[failure] = (totals.failures[failure] ?? 0) + 1;
        else totals.succeeded++;
      }
    };
  }

  snapshot() { return { startedAt: this.startedAt, entries: structuredClone([...this.entries.values()]) }; }
}
export type ModelOperation = ReturnType<GatewayUsage['begin']>;
