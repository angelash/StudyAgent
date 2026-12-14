import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TaskRepository, type TaskIntent } from '../../infrastructure/task-repository';
import { CourseCraftResearchService } from '../learning/course-craft-research.service';
import type { XiaojiuChatService } from './xiaojiu-chat.service';
import { DirectApiError } from './direct-api';
import { courseGenerationPurpose, failGenerationTask, GatewayError } from './gateway-error';

const job: TaskIntent = { id: 'job-one', ownerUserId: 'private-owner', requestKey: 'private-key', kind: 'assistant.turn.reply',
  maxAttempts: 3, payloadHash: 'private-hash', payload: { question: 'private-question' }, createdAt: new Date(1000).toISOString() };

describe('terminal provider results and durable text task monitoring', () => {
  let db: DatabaseSync;
  let now: number;
  async function queue() {
    now = 1000;
    db = new DatabaseSync(':memory:');
    const tasks = new TaskRepository(db, undefined, () => now);
    await tasks.open();
    await tasks.insert([job]);
    return tasks;
  }
  afterEach(() => { if (db?.isOpen) db.close(); });

  it.each(['client', 'model', 'rate', 'timeout', 'invalid-output', 'upstream'] as const)('stops %s at shutdown, permitting an explicit retry', async failure => {
    const tasks = await queue();
    await tasks.insert([job]);
    expect((await tasks.summary()).counts.queued).toBe(1);
    const task = (await tasks.claim([job.kind]))!;
    expect(await tasks.claim([job.kind])).toBeNull();
    await failGenerationTask(tasks, task, new GatewayError(failure, 'private-error'), 'worker_stopped', true);
    now += 100_000;
    expect(await tasks.claim([job.kind])).toBeNull();
    const code = 'gateway_' + failure.replace('-', '_');
    const failed = (await tasks.find(job.ownerUserId, job.kind, job.requestKey))!;
    expect(failed).toMatchObject({ id: task.id, state: 'failed', errorCode: code, attempts: 1 });
    const summary = await tasks.summary();
    expect(summary.generation).toMatchObject([{ failed: 1, gatewayFailures: { [code]: 1 } }]);
    expect(JSON.stringify(summary)).not.toContain('private-');
    expect(JSON.stringify(await tasks.history(job.id))).not.toContain('private-error');
    await tasks.retry(job.id, failed.version);
    await expect(tasks.retry(job.id, failed.version)).rejects.toThrow();
    now += 123;
    expect(await tasks.claim([job.kind])).toMatchObject({ id: task.id, generation: 2, attempts: 1, requestKey: job.requestKey });
    expect((await tasks.summary()).generation).toMatchObject([{ running: 1, manualRetries: 1, repeatClaims: 0 }]);
    expect((await tasks.history(job.id)).filter(row => row.action === 'claimed').at(-1)?.detail).toMatchObject({ generation: 2, queueWaitMs: 123 });
  });

  it('distinguishes waiting, backoff and lease recovery without exposing request keys', async () => {
    const tasks = await queue();
    await tasks.insert([{ ...job, id: 'other', kind: 'pdf.import' }]);
    const queued = await tasks.summary();
    expect(queued.counts.queued).toBe(2);
    expect(queued.generation).toMatchObject([{ pending: 1, readySince: new Date(now).toISOString() }]);
    const claimed = (await tasks.claim([job.kind]))!;
    await failGenerationTask(tasks, claimed, new Error('shutdown'), 'worker_stopped', true);
    expect((await tasks.summary()).generation).toMatchObject([{ pending: 1, readySince: null }]);
    now += 2500;
    const resumed = (await tasks.claim([job.kind], 100))!;
    now += 150;
    const recovered = (await tasks.claim([job.kind]))!;
    expect((await tasks.summary()).generation).toMatchObject([{ pending: 0, running: 1, repeatClaims: 2, manualRetries: 0 }]);
    expect((await tasks.history(job.id)).filter(row => row.action === 'claimed').map(row => row.detail)).toMatchObject([
      { queueWaitMs: 0, recoveredLease: false }, { queueWaitMs: 500, recoveredLease: false }, { queueWaitMs: 50, recoveredLease: true },
    ]);
    expect(await failGenerationTask(tasks, resumed, new GatewayError('rate'), 'worker_stopped', false)).toBe(false);
    await tasks.finish({ id: recovered.id, token: recovered.leaseToken! });
    expect((await tasks.summary()).generation).toMatchObject([{ succeeded: 1 }]);
  });

  it('retains direct API failure codes without requeueing', async () => {
    const tasks = await queue(), task = (await tasks.claim([job.kind]))!;
    await failGenerationTask(tasks, task, new DirectApiError('timeout'), 'assistant_turn_failed', true);
    expect(await tasks.get(task.id)).toMatchObject({ state: 'failed', errorCode: 'assistant_api_timeout' });
  });

  it('propagates typed planning failures before search and identifies each course stage', async () => {
    const error = new GatewayError('client');
    const structured = vi.fn().mockRejectedValue(error);
    const research = new CourseCraftResearchService({ structured } as unknown as XiaojiuChatService);
    await expect(research.search('topic', 'model', new AbortController().signal)).rejects.toBe(error);
    expect(structured).toHaveBeenCalledOnce();
    expect(structured.mock.calls[0][0].purpose).toBe('blueprint');
    expect(['outline', 'source-index', 'chunk-plan', 'lesson', 'review'].map(stage => courseGenerationPurpose({ stage })))
      .toEqual(['blueprint', 'blueprint', 'blueprint', 'lesson', 'review']);
  });
});
