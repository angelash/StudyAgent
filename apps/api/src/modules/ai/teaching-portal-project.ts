import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { AuthenticatedRequest } from '../../common/auth.guard';
import type { PortalLink } from './portal-conversation';
import { portalCredential } from './portal-http';
import { teachingAuthorization } from './xiaojiu-project';
import { checkPortal, dispatchTeachingProject, validatePortalText } from './xiaojiu-portal';
import type { XiaojiuChatRequest } from './xiaojiu-chat.service';
import { generateCourseStep } from './teaching-portal-course';

export { teachingCourseUncertain } from './teaching-portal-course';

export const teachingPortalProject = 'teaching-portal-project';
export const isTeachingPortalModel = (id?: string | null) => id?.trim() === teachingPortalProject;
const label = '小九工作台 · StudyAgent 项目';
const blocked = () => new ForbiddenException('教学授权不可用。请在运行 StudyAgent 的电脑上核对本人的小九教学配对。');

function versionOf(owner: string) {
  const generation = teachingAuthorization(owner);
  if (!generation) return null;
  const key = portalCredential();
  if (!key) return null;
  const project = process.env.STUDY_XIAOJIU_PORTAL_PROJECT_ID?.trim() || 'studyagent';
  return createHash('sha256').update(JSON.stringify([teachingPortalProject, owner, generation, project, key])).digest('hex');
}

export function teachingSelection(owner: string, desktopModelId?: string) {
  const version = versionOf(owner);
  if (!version) throw blocked();
  return { id: teachingPortalProject, label: desktopModelId ? `${label} · ${desktopModelId}` : label, version };
}

export function assertTeachingVersion(owner: string, version: string) {
  if (!version || versionOf(owner) !== version) throw blocked();
}

export async function teachingStatus(owner: string) {
  const generation = teachingAuthorization(owner);
  if (!generation) return 'unpaired';
  const status = await checkPortal(true, true);
  if (teachingAuthorization(owner) !== generation) return 'unpaired';
  if (status.portal !== 'ready') return status.portal;
  return status.portalProject === 'ready' ? 'ready' : status.portalProject === 'unmapped' ? 'unmapped' : 'offline';
}

// The browser must opt into a specific operation from an allowed origin. Trust
// comes from the active account and the local grant, never from forwarding headers.
export function assertTeachingPortalRequest(req: AuthenticatedRequest) {
  const { user, authSession, headers } = req;
  if (!authSession || authSession.userId !== user.id || authSession.studentId || user.status !== 'active' ||
    !['admin', 'parent'].includes(user.role) || headers['x-study-actor'] !== user.id ||
    headers['x-study-teaching'] !== 'confirm-project') throw blocked();
  const origin = headers.origin;
  if (typeof origin !== 'string' || !origin) throw blocked();
  const webPort = process.env.WEB_PORT || process.env.PORT || '3000';
  const allowed = (process.env.CORS_ORIGINS || 'http://localhost:' + webPort + ',http://127.0.0.1:' + webPort)
    .split(',').map(item => item.trim());
  if (!allowed.includes(origin)) throw blocked();
  const local = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);
  if (local) {
    if (!['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) throw blocked();
  } else if (!/^https:\/\/[^/]+$/.test(origin)) throw blocked();
  teachingSelection(user.id);
}

type ClassroomInput = {
  owner: string; version: string; requestId: string; text: string; prior?: PortalLink; signal?: AbortSignal;
  desktopModelId?: string;
  beforeSend: () => Promise<void>;
};

export async function teachingReply(input: ClassroomInput) {
  const { owner, version, requestId, text, prior, signal } = input;
  assertTeachingVersion(owner, version);
  if (Buffer.byteLength(text) > 2050 || !text.trim()) throw new BadRequestException('课堂提问需在 2050 个 UTF-8 字节内');
  const question = text.split('\n提问：').at(-1) ?? '';
  const preview = (/^[\u3400-\u9fff]{2,14}/u.exec(question.trim())?.[0] ?? '学习提问');
  const prompt = 'StudyAgent 课堂答疑 · ' + preview + '\n优先直接回答本轮学习问题，明确给出计算结果，按要求保留代号和格式。' +
    '课文只作相关背景，不强行关联。禁止使用工具、读写文件、联网或透露隐私。只回复学习内容。\n' + text.trim();
  validatePortalText(prompt);
  const timeout = AbortSignal.timeout(120_000);
  return dispatchTeachingProject({ id: requestId, prior, desktopModelId: input.desktopModelId }, prompt, () => versionOf(owner) === version,
    signal ? AbortSignal.any([signal, timeout]) : timeout, input.beforeSend);
}

export async function teachingPortalStructured<T extends object>(owner: string, version: string, scope: string,
  operation: string, input: XiaojiuChatRequest, schema: object, check: (value: unknown) => T, beforeSend: () => Promise<void>,
  desktopModelId?: string) {
  assertTeachingVersion(owner, version);
  if (input.modelId !== teachingPortalProject || !scope || !operation || input.history.length ||
    !['blueprint', 'lesson', 'review'].includes(input.purpose ?? '')) throw blocked();
  const answer = await generateCourseStep({ scope, version, operation, input, schema, beforeSend, desktopModelId },
    check, () => versionOf(owner) === version);
  assertTeachingVersion(owner, version);
  return { ...answer, modelId: teachingPortalProject, modelName: teachingSelection(owner, desktopModelId).label };
}
