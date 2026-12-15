import { BadRequestException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import type { XiaojiuModelOption } from '@study-agent/contracts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AssistantMessage } from '../../infrastructure/in-memory-store.service';
import type { AssistantPreparation, RenderedAssistantReply } from './assistant-turn-record';
import { isPortal, portalAnswer, portalProject, portalReply, portalState, portalVersion, projectModels } from './xiaojiu-portal';
import { ConnectionError, desktopBinding, desktopPairCode, pluginReady, projectReply } from './xiaojiu-project';
import { teachingStatus } from './teaching-portal-project';
import { codexWebStatus, runCodexWeb } from './codex-web';
import { DirectApiError, runDirectApi } from './direct-api';

const personal = {
  [portalAnswer]: { label: '小九工作台 · 单轮', source: 'xiaojiu', note: '只发送当前问题，不会创建项目会话。' },
  [portalProject]: { label: '小九工作台 · StudyAgent 项目', source: 'xiaojiu', note: '桌面项目会话可能使用本机工具。' },
  'personal-xiaojiu': { label: '小九 AI · StudyAgent 项目', source: 'xiaojiu', note: '在小九 AI 中确认，本次问题和回答将出现在指定项目。' },
  'personal-codex': { label: 'Codex · ChatGPT 授权', source: 'codex-web', note: '使用本机独立的 ChatGPT 登录。' },
  'personal-deepseek': { label: 'DeepSeek Flash · 个人 API', source: 'direct-api', note: '使用本人的临时 Key 调用 DeepSeek 官方 API。' },
} as const;
type PersonalId = keyof typeof personal;
export const isPersonal = (id: string | null | undefined): id is PersonalId => !!id && Object.hasOwn(personal, id);

type Secret = { key: string; version: string; expires: number; timer: NodeJS.Timeout; revoke: AbortController };
const keys = new Map<string, Secret>();
const ttl = 8 * 60 * 60 * 1000;
function forget(owner: string) {
  const entry = keys.get(owner);
  if (entry) { keys.delete(owner); clearTimeout(entry.timer); entry.revoke.abort(); }
}
function secret(owner: string) {
  const entry = keys.get(owner);
  if (entry && entry.expires <= Date.now()) { forget(owner); return; }
  return entry;
}

// Keys never enter the durable job, a DTO, an exception message or the browser's saved model preference.
export function configureDeepSeek(owner: string, body: unknown) {
  const input = z.object({ key: z.string().trim().regex(/^[\x21-\x7e]{8,4096}$/).nullable() }).strict().safeParse(body);
  if (!owner || !input.success) throw new BadRequestException('请填写有效的 DeepSeek API Key');
  const key = input.data.key;
  forget(owner);
  if (key) {
    const timer = setTimeout(() => forget(owner), ttl);
    timer.unref();
    keys.set(owner, { key, timer, version: randomUUID(), expires: Date.now() + ttl, revoke: new AbortController() });
  }
  return { configured: Boolean(key) };
}

export async function personalConnections(owner: string, local = false) {
  const paired = !!desktopBinding(owner);
  const plugin = paired ? (pluginReady() ? 'ready' : 'offline') : 'unpaired';
  const [codex, portal, teachingPortalProject] = await Promise.all([
    paired ? codexWebStatus() : 'unpaired' as const, portalState(owner, local), teachingStatus(owner),
  ]);
  const api = !!secret(owner);
  const models: XiaojiuModelOption[] = [];
  function add(id: PersonalId) {
    const { label, note } = personal[id];
    models.push({ id, label, catalogLabel: label, description: note, provider: '个人连接', providerKey: 'personal',
      primary: false, default: false, inputModalities: ['text'] });
  }
  if (portal.portalProject === 'ready') add(portalProject);
  if (portal.portal === 'ready') add(portalAnswer);
  if (plugin === 'ready') add('personal-xiaojiu');
  if (codex === 'ready') add('personal-codex');
  if (api) add('personal-deepseek');
  const desktopCatalog = portal.portalProject === 'ready' || teachingPortalProject === 'ready' ? await projectModels() : null;
  return { paired, plugin, codex, api, models, ...portal, teachingPortalProject, desktopCatalog, pairCode: desktopPairCode(owner) };
}

function versionOf(owner: string, id: PersonalId) {
  if (isPortal(id)) return portalVersion(owner, id);
  return id === 'personal-deepseek' ? secret(owner)?.version : desktopBinding(owner);
}

export function personalSelection(owner: string, modelId: PersonalId) {
  const version = versionOf(owner, modelId);
  if (!version) throw new ForbiddenException('个人连接尚未配置或已解绑，请在本人独立助教中重新连接');
  if (modelId === 'personal-xiaojiu' && !pluginReady())
    throw new ConnectionError('assistant_plugin_offline', '请打开小九 AI 的 StudyAgent 对话插件并刷新状态');
  return { modelId, modelName: personal[modelId].label, execution: personal[modelId].source, connectionVersion: version };
}

export function assertPersonalVersion(owner: string, prepared: AssistantPreparation) {
  const id = prepared.modelId;
  if (!isPersonal(id)) return;
  const version = versionOf(owner, id);
  if (!owner || !version || version !== prepared.connectionVersion || prepared.execution !== personal[id].source ||
      prepared.session.pageContext !== 'studio' || prepared.session.studentId !== null || prepared.session.userRole !== 'parent')
    throw new ForbiddenException('个人连接或学习身份已变更，请重新提问');
}

// Pair messages by their actual reply ID. Never replay a personal question to a different provider, including legacy Auto.
export function providerHistory(rows: AssistantMessage[], modelId: string | null) {
  if (modelId === 'personal-xiaojiu' || isPortal(modelId)) return [];
  const channel = (id?: string | null) => isPersonal(id) || id?.startsWith('api-') ? id : 'legacy';
  const selected = channel(modelId);
  const byUser = new Map(rows.filter(row => row.sender === 'assistant' && row.inReplyTo).map(row => [row.inReplyTo!, channel(row.modelId)]));
  return rows.filter(row => (row.sender === 'assistant' ? channel(row.modelId) : byUser.get(row.id)) === selected)
    .slice(-10).map(row => ({ role: row.sender, content: row.content }));
}

const schema = { type: 'object', properties: { reply: { type: 'string' } }, required: ['reply'], additionalProperties: false };
export async function personalReply(owner: string, prepared: AssistantPreparation, instructions: string, signal?: AbortSignal,
  beforeSend?: () => Promise<void>): Promise<RenderedAssistantReply> {
  const { modelId, modelName, execution: source, message, history } = prepared;
  if (!isPersonal(modelId)) throw new BadRequestException('个人连接不存在');
  assertPersonalVersion(owner, prepared);
  const timeoutMs = 120_000;
  try {
    let reply: string;
    if (isPortal(modelId)) {
      const result = await portalReply(owner, prepared, signal, beforeSend);
      const text = z.string().trim().min(1).max(4000).parse(result.reply);
      assertPersonalVersion(owner, prepared);
      signal?.throwIfAborted();
      return { ...result, reply: text, source, modelId, modelName, evidenceIds: [] };
    } else if (modelId === 'personal-xiaojiu') {
      reply = await projectReply(owner, prepared.session.id, message, signal);
    } else {
      const prompt = [instructions, '只输出一个 JSON 对象，唯一字段为 reply，回答不超过 4000 字符。不要使用工具。',
        JSON.stringify({ history, message })].join('\n');
      let text: string;
      if (modelId === 'personal-codex') {
        text = await runCodexWeb({ prompt, schema, signal, timeoutMs });
      } else {
        const entry = secret(owner);
        if (!entry) throw new ServiceUnavailableException();
        const abort = signal ? AbortSignal.any([signal, entry.revoke.signal]) : entry.revoke.signal;
        text = await runDirectApi({ prompt, schema, signal: abort, timeoutMs }, { DEEPSEEK_API_KEY: entry.key });
      }
      try {
        reply = z.object({ reply: z.string().trim().min(1).max(4000) }).strict().parse(JSON.parse(text)).reply;
      } catch {
        if (modelId === 'personal-deepseek') throw new DirectApiError('invalid-output');
        throw new ConnectionError('assistant_connection_failed', '个人模型未返回有效回答');
      }
    }
    assertPersonalVersion(owner, prepared);
    if (signal?.aborted) throw new ServiceUnavailableException();
    return { reply, source, modelId, modelName, evidenceIds: [] };
  } catch (error) {
    if (error instanceof ConnectionError) throw error;
    if (modelId === 'personal-deepseek' && error instanceof DirectApiError) throw error;
    throw new ConnectionError('assistant_connection_failed', '个人模型未正常完成本次回答，请检查连接与授权');
  }
}
