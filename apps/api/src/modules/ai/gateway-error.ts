import { ServiceUnavailableException } from '@nestjs/common';
import type { TaskRepository, TaskRow } from '../../infrastructure/task-repository';
import type { GatewayFailure } from './gateway-availability';
import { DirectApiError } from './direct-api';

/** The provider owns the entire automatic retry budget. A worker only sees its terminal result. */
export class GatewayError extends ServiceUnavailableException {
  constructor(readonly failure: GatewayFailure, message = '小九服务暂未完成本次请求，请稍后再试') {
    super(message);
  }
}

export function isGatewayError(error: unknown): error is GatewayError {
  return error instanceof GatewayError;
}

/** Recover interrupted workers, but never replay an exhausted gateway call on shutdown. */
export function failGenerationTask(tasks: Pick<TaskRepository, 'fail'>, task: Pick<TaskRow, 'id' | 'leaseToken'>,
  error: unknown, fallback: string, stopping: boolean) {
  if (fallback.endsWith('_context_changed')) return tasks.fail(task.id, task.leaseToken!, fallback, false);
  if (fallback === 'assistant_turn_stopped' && !stopping) return tasks.fail(task.id, task.leaseToken!, fallback, false);
  if (isGatewayError(error)) return tasks.fail(task.id, task.leaseToken!, 'gateway_' + error.failure.replace(/-/g, '_'), false);
  if (error instanceof DirectApiError && error.kind !== 'cancelled') return tasks.fail(task.id, task.leaseToken!, error.taskCode, false);
  return tasks.fail(task.id, task.leaseToken!, fallback, stopping);
}

export function courseGenerationPurpose(input: object): 'blueprint' | 'lesson' | 'review' {
  const stage = 'stage' in input ? input.stage : undefined;
  return stage === 'lesson' || stage === 'review' ? stage : 'blueprint';
}
