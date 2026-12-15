import { ForbiddenException } from '@nestjs/common';
import type { AuthenticatedRequest } from '../../common/auth.guard';
import type { InMemoryAuthSession, InMemoryStoreService, InMemoryUserAccount } from '../../infrastructure/in-memory-store.service';
import type { TaskRow } from '../../infrastructure/task-repository';
import type { XiaojiuChatRequest, XiaojiuChatService } from '../ai/xiaojiu-chat.service';
import { assertTeachingPortalRequest, assertTeachingVersion, isTeachingPortalModel, teachingPortalStructured } from '../ai/teaching-portal-project';
import { ConnectionError } from '../ai/xiaojiu-project';
import type { CourseCraftRecord } from './course-craft-record';

function denied(): never {
  throw new ForbiddenException('请由已授权的本人在原教学项目中确认建课，关联档案仅用于本地归属。');
}

function assertOwner(store: InMemoryStoreService, user: InMemoryUserAccount, studentId: string | null) {
  if (user.role === 'student' || (studentId && !store.find('bindings', { parentUserId: user.id, studentId, status: 'active' }))) denied();
}

/** A controller confirmation authorizes this operation only. Never accept a client-supplied binding or scope. */
export function confirmCraftProject(store: InMemoryStoreService, user: InMemoryUserAccount, session: InMemoryAuthSession,
  request: AuthenticatedRequest | undefined, modelId: string, studentId: string | null) {
  if (!isTeachingPortalModel(modelId)) return;
  if (!request || request.user.id !== user.id || request.authSession.tokenHash !== session.tokenHash || session.studentId) denied();
  assertOwner(store, user, studentId);
  assertTeachingPortalRequest(request);
}

export function checkCraftProject(store: InMemoryStoreService, user: InMemoryUserAccount, row: CourseCraftRecord) {
  if (!isTeachingPortalModel(row.modelId)) {
    if (row.projectVersion || row.sourceMode || row.desktopModelId) denied();
    return;
  }
  if (user.id !== row.ownerUserId || !row.projectVersion) denied();
  if (row.sourceMode === 'topic') {
    if (row.sources.length > 1 || row.sources.some(source =>
      source.kind !== 'user_topic' || source.content !== '用户指定的学习主题：' + row.prompt || source.title !== '用户学习主题')) denied();
  } else if (row.sources.some(source => source.kind !== 'search_excerpt')) denied();
  assertOwner(store, user, row.studentId);
  assertTeachingVersion(user.id, row.projectVersion);
}

/** Only a confirmed command can authorize one generation of the specific durable task. */
export function authorizeCraftTask(row: CourseCraftRecord, id: string, generation = 1) {
  if (row.projectVersion) row.projectTask = { id, generation };
}

export function checkCraftTask(row: CourseCraftRecord, task: TaskRow) {
  if (!row.projectVersion) return;
  if (row.projectTask?.id !== task.id || row.projectTask.generation !== task.generation ||
    task.attempts !== 1 || task.maxAttempts !== 1) denied();
}

/** A cancellation or expired lease during portal preflight must stop the outgoing request. */
export async function checkCraftLease(store: InMemoryStoreService, task: TaskRow, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!task.leaseToken || !await store.tasks.heartbeat(task.id, task.leaseToken)) denied();
  signal.throwIfAborted();
}

export function craftStructured<T extends object>(chat: XiaojiuChatService, row: CourseCraftRecord | undefined,
  operation: string, input: XiaojiuChatRequest, schema: object, check: (raw: unknown) => T, beforeSend: () => Promise<void>) {
  if (row && row.modelId !== input.modelId) denied();
  if (!isTeachingPortalModel(input.modelId)) return chat.structured(input, schema, check);
  if (!row?.projectVersion || row.authorization.role === 'student' || !beforeSend) denied();
  assertTeachingVersion(row.ownerUserId, row.projectVersion);
  return teachingPortalStructured(row.ownerUserId, row.projectVersion, row.id, operation, input, schema, check, beforeSend,
    row.desktopModelId);
}

export function craftFailure(error: unknown, fallback: string) {
  return error instanceof ConnectionError && (error.taskCode === 'assistant_portal_failed' || error.taskCode === 'assistant_portal_uncertain')
    ? error.taskCode : fallback;
}
