import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { ClassroomSession } from '@study-agent/contracts';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedRequest } from '../../common/auth.guard';
import type { InMemoryStoreService } from '../../infrastructure/in-memory-store.service';
import { assertTeachingPortalRequest, assertTeachingVersion, teachingPortalProject } from '../ai/teaching-portal-project';
import type { ClassroomProject, ClassroomTurnRecord } from './classroom-turn-record';

const modes = { question: '回答疑问', example: '换个例子', simplify: '讲得简单些', prerequisite: '解释基础', compare: '对比说明' };

/** Never forward a linked learner's lesson, question, answers, profile or transcript. */
export function projectText(linked: boolean, intent: ClassroomTurnRecord['intent'], sentence: string, message: string) {
  if (linked && intent !== 'question') throw new BadRequestException('关联档案的课堂只能发送你本人输入的提问。');
  const text = linked ? message : '讲法：' + modes[intent] + '\n当前一句：' + sentence + '\n提问：' + message;
  if (Buffer.byteLength(text) > 2050 || Buffer.byteLength(JSON.stringify(text)) > 3600 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text))
    throw new BadRequestException('发送给小九的内容限 2050 个 UTF-8 字节，不能包含控制字符或过多转义字符。请缩短提问。');
  return text;
}

function projectTurns(store: InMemoryStoreService, session: ClassroomSession) {
  return store.select('classroomTurns', { ownerUserId: session.ownerUserId, sessionId: session.id, modelId: teachingPortalProject });
}

export function ordinaryHistory(session: ClassroomSession) {
  return session.messages.filter(message => message.modelId !== teachingPortalProject).map(({ role, content }) => ({ role, content }));
}

export function projectNeedsReview(project: ClassroomProject, task: { generation: number; errorCode: string | null }) {
  return project.generation !== task.generation || (project.attempted && task.errorCode !== 'classroom_project_unavailable');
}

// A failed or interrupted request can have advanced the remote conversation. Only
// continue from a confirmed, published reply in the very same classroom and grant.
function previousProject(store: InMemoryStoreService, session: ClassroomSession, version: string, exclude?: string) {
  const rows = projectTurns(store, session).filter(row => row.id !== exclude && row.studentId === session.studentId &&
    row.authorization.project?.version === version).sort((a, b) => b.authorization.project!.sequence - a.authorization.project!.sequence);
  const latest = rows[0], previous = latest?.authorization.project;
  const prior = latest?.status === 'completed' && session.messages.some(message => message.id === latest.assistantMessageId)
    ? previous?.link : undefined;
  return { sequence: (previous?.sequence ?? 0) + 1, prior };
}

function projectLogin(store: InMemoryStoreService, owner: string, loginId: string) {
  const login = loginId && store.find('sessions', { id: loginId, userId: owner });
  if (!login || login.studentId || login.revokedAt || !(Date.parse(login.expiresAt) > Date.now()))
    throw new ForbiddenException('原登录已失效，请重新登录后确认课堂提问。');
}

export function confirmClassroomProject(store: InMemoryStoreService, req: AuthenticatedRequest, studentId: string | null) {
  assertTeachingPortalRequest(req);
  projectLogin(store, req.user.id, req.authSession.id);
  if (!studentId) return;
  const binding = store.find('bindings', { parentUserId: req.user.id, studentId, status: 'active' });
  if (!binding) throw new ForbiddenException('只能在本人绑定的学习档案中使用小九项目。');
  return binding.id;
}

export function newClassroomProject(store: InMemoryStoreService, session: ClassroomSession, version: string, loginId: string): ClassroomProject {
  const { sequence, prior } = previousProject(store, session, version);
  return { version, loginId, requestId: randomUUID(), sequence, generation: 1, ...(prior ? { prior: structuredClone(prior) } : {}) };
}

export function checkClassroomProject(store: InMemoryStoreService, session: ClassroomSession, turn: ClassroomTurnRecord) {
  const project = turn.authorization.project;
  if (!project || turn.modelId !== teachingPortalProject || !['admin', 'parent'].includes(turn.authorization.role))
    throw new ForbiddenException('课堂项目授权不可用');
  if (turn.studentId && (!turn.authorization.bindingId || turn.authorization.guardianId))
    throw new ForbiddenException('课堂缺少本人绑定授权。');
  projectLogin(store, turn.ownerUserId, project.loginId);
  assertTeachingVersion(turn.ownerUserId, project.version);
  const { sequence, prior } = previousProject(store, session, project.version, turn.id);
  if (project.sequence !== sequence || project.prior?.conversationId !== prior?.conversationId ||
      project.prior?.remoteId !== prior?.remoteId || project.prior?.lastRef !== prior?.lastRef ||
      turn.context !== projectText(Boolean(session.studentId), turn.intent, turn.position.sentenceText, turn.message))
    throw new ConflictException('项目对话或课堂内容已更新，请重新提问。');
}
