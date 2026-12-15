import { BadRequestException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { ConnectionError, desktopAuthorization } from './xiaojiu-project';
import { portalConversation, type PortalLink } from './portal-conversation';
import { portalCredential, portalHttp, PortalHttpError } from './portal-http';
import type { AssistantPreparation } from './assistant-turn-record';

export const portalAnswer = 'personal-portal-answer', portalProject = 'personal-portal-project';
export const isPortal = (id?: string | null) => id === portalAnswer || id === portalProject;
const projectId = () => process.env.STUDY_XIAOJIU_PORTAL_PROJECT_ID?.trim() || 'studyagent';
const uuid = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
const job = z.object({ id: uuid, operation: z.literal('text.answer'), status: z.enum(['running', 'succeeded', 'failed']),
  result: z.object({ text: z.string().trim().min(1).max(4000) }).optional() });
type PortalState = {
  portal: 'unpaired' | 'disabled' | 'offline' | 'unauthorized' | 'busy' | 'ready';
  portalProject: 'disabled' | 'local-only' | 'unmapped' | 'offline' | 'ready';
};

export function portalVersion(owner: string, model: string) {
  const grant = desktopAuthorization(owner);
  if (!grant?.portal || (model === portalProject && grant.portal !== 'project')) return null;
  const token = portalCredential();
  if (!token) return null;
  return createHash('sha256').update(JSON.stringify([grant.generation, model, projectId(), token])).digest('hex');
}

export function validatePortalText(text: string) {
  if (!text.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text) ||
      Buffer.byteLength(text) > 2400 || Buffer.byteLength(JSON.stringify(text)) > 3950)
    throw new BadRequestException('小九工作台单条消息最多 2400 个 UTF-8 字节，不能包含控制字符或过多转义字符');
}

async function projectState(token: string, signal: AbortSignal, id: string): Promise<PortalState['portalProject']> {
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(id)) return 'unmapped';
  const session = await portalHttp(token, '/session', signal);
  if (!z.object({ authenticated: z.literal(true), localWorkspace: z.literal(true) }).safeParse(session).success) return 'local-only';
  const list = z.object({ projects: z.array(z.object({ id: z.string(), name: z.string(), kind: z.string() })) })
    .parse(await portalHttp(token, '/projects', signal));
  const target = list.projects.filter(p => p.id === id);
  if (target.length !== 1 || target[0].kind !== 'project' || !/^study[ -]?agent$/i.test(target[0].name.trim())) return 'unmapped';
  const source = await portalHttp(token, '/projects/' + id + '/conversation-sources', signal);
  return z.object({ desktop: z.object({ available: z.literal(true) }) }).safeParse(source).success ? 'ready' : 'unmapped';
}

// Called only after a local opt-in, or by the fixed-purpose CLI self check.
export async function checkPortal(allowProject: boolean, local: boolean): Promise<PortalState> {
  const token = portalCredential(), signal = AbortSignal.timeout(4500);
  const state: PortalState = { portal: 'unauthorized', portalProject: 'disabled' };
  if (!token) return state;
  try {
    const status = z.object({ online: z.boolean(), busy: z.boolean() }).parse(await portalHttp(token, '/assistant/status', signal));
    state.portal = !status.online ? 'offline' : status.busy ? 'busy' : 'ready';
    if (allowProject) {
      state.portalProject = !local ? 'local-only' : !status.online ? 'offline'
        : await projectState(token, signal, projectId()).catch(() => 'offline' as const);
    }
  } catch (error) {
    state.portal = error instanceof PortalHttpError && [401, 403].includes(error.status) ? 'unauthorized' : 'offline';
  }
  return state;
}

export async function portalState(owner: string, local: boolean): Promise<PortalState> {
  const grant = desktopAuthorization(owner);
  if (!grant?.portal) return { portal: grant ? 'disabled' : 'unpaired', portalProject: 'disabled' };
  return checkPortal(grant.portal === 'project', local || grant.httpsProject);
}

export const desktopModelSchema = z.string().regex(/^(?!auto$|api-|personal-|teaching-)[a-z0-9][a-z0-9._:-]{0,179}$/i);
const desktopCatalog = z.object({
  projectId: z.string(), source: z.literal('desktop'), at: z.number().int().positive(),
  models: z.array(z.object({ id: desktopModelSchema, label: z.string().min(1).max(180), available: z.boolean() })).max(2000),
});

export async function projectModels(signal = AbortSignal.timeout(4000)) {
  const token = portalCredential(), id = projectId();
  if (!token || !/^[a-z][a-z0-9-]{0,31}$/.test(id)) return null;
  try {
    const data = desktopCatalog.parse(await portalHttp(token, '/projects/' + id + '/models', signal));
    return data.projectId === id && Math.abs(Date.now() - data.at) <= 180_000 ? data : null;
  } catch { return null; }
}

type Dispatch = { id: string; prior?: PortalLink; desktopModelId?: string };
async function dispatch(mode: string, token: string, turn: Dispatch, message: string, authorized: () => boolean, signal: AbortSignal,
  beforeSend?: () => Promise<void>) {
  let sent = false;
  const id = projectId();
  async function call(path: string, body?: object) {
    // Project preflight and conversation readback can outlive the login or task lease.
    if (body && beforeSend) await beforeSend();
    signal.throwIfAborted();
    if (!authorized()) throw Error('binding_changed');
    if (body) sent = true;
    return portalHttp(token, path, signal, body, path === '/assistant/jobs' ? turn.id : undefined);
  }
  try {
    if (!uuid.safeParse(turn.id).success || !authorized()) throw Error('unavailable');
    if (mode === portalProject) {
      if (await projectState(token, signal, id) !== 'ready') throw Error('unmapped');
      if (turn.desktopModelId) {
        const directory = await projectModels(signal);
        if (!directory?.models.some(row => row.available && row.id === turn.desktopModelId)) throw Error('model_unavailable');
      }
      const result = await portalConversation(call, id, turn.id, message, turn.prior, signal, turn.desktopModelId);
      return { reply: result.reply, portalLink: result.link };
    }
    if (mode !== portalAnswer) throw Error('invalid_operation');
    let receipt = job.parse(await call('/assistant/jobs', { operation: 'text.answer', text: message }));
    const expected = receipt.id;
    while (receipt.status === 'running') {
      await delay(850, undefined, { signal });
      receipt = job.parse(await call('/assistant/jobs/' + expected));
      if (receipt.id !== expected) throw Error('receipt_changed');
    }
    if (receipt.status !== 'succeeded' || !receipt.result) throw Error('failed');
    return { reply: receipt.result.text };
  } catch {
    throw sent ? new ConnectionError('assistant_portal_uncertain', '未能核对小九回复，操作可能已执行，请先检查工作台')
      : new ConnectionError('assistant_portal_failed', '请检查小九工作台、设备及项目映射');
  }
}

/** Server-side callers supply a fresh, revocable grant, never a target or a browser-supplied credential. */
export async function dispatchTeachingProject(turn: Dispatch, text: string, authorized: () => boolean, signal: AbortSignal,
  beforeSend: () => Promise<void>) {
  validatePortalText(text);
  const token = portalCredential();
  if (!token || !authorized() || typeof beforeSend !== 'function') throw new ConnectionError('assistant_portal_failed', '教学连接未授权');
  const result = await dispatch(portalProject, token, turn, text, () => token === portalCredential() && authorized(), signal, beforeSend);
  if (!result.portalLink || !authorized()) throw new ConnectionError('assistant_portal_uncertain', '请在小九核对本次教学请求');
  return { reply: result.reply, portalLink: result.portalLink };
}

export async function portalReply(owner: string, prepared: AssistantPreparation, signal?: AbortSignal,
  beforeSend?: () => Promise<void>) {
  const { portalRequest, message, modelId, connectionVersion } = prepared;
  validatePortalText(message);
  const token = portalCredential();
  if (!portalRequest || !modelId || !connectionVersion || !token || (portalRequest.httpsLoginId && !beforeSend))
    throw new ConnectionError('assistant_portal_failed', '缺少工作台授权或请求标识');
  const timeout = AbortSignal.timeout(120_000);
  const authorized = () => token === portalCredential() && connectionVersion === portalVersion(owner, modelId) &&
    (!portalRequest.httpsLoginId || desktopAuthorization(owner)?.httpsProject === true);
  return dispatch(modelId, token, portalRequest, message, authorized,
    signal ? AbortSignal.any([signal, timeout]) : timeout, beforeSend);
}

/** CLI only. Never accepts arbitrary input or a caller-supplied destination. */
export async function portalProbe(project: boolean, desktopModelId?: string) {
  const status = await checkPortal(true, true);
  const token = portalCredential();
  if (!token || (project ? status.portalProject : status.portal) !== 'ready') return { ...status, verified: false };
  const signal = AbortSignal.timeout(120_000);
  const id = randomUUID(), tag = 'SA-' + id.slice(0, 8);
  const ask = (id: string, text: string, prior?: PortalLink) =>
    dispatch(project ? portalProject : portalAnswer, token, { id, prior, desktopModelId }, text, () => token === portalCredential(), signal);
  const first = await ask(id, 'StudyAgent 连接自检。不要调用工具或访问文件。计算 17 加 25，只回复 ' + tag + ' 和结果。');
  const valid = first.reply.includes(tag) && /\b42\b/.test(first.reply.replaceAll(tag, ''));
  if (!project || !valid || !first.portalLink) return { ...status, verified: valid && !project };
  const second = await ask(randomUUID(), '不要调用工具或访问文件。请将上次结果加 1，只回复上次的标记和新结果。', first.portalLink);
  return { ...status, verified: second.portalLink?.conversationId === first.portalLink.conversationId &&
    second.reply.includes(tag) && /\b43\b/.test(second.reply.replaceAll(tag, '')) };
}
