import { ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { studyDataRoot, workspaceRoot } from '../../infrastructure/workspace-paths';

export class ConnectionError extends ServiceUnavailableException {
  constructor(readonly taskCode: 'assistant_plugin_declined' | 'assistant_plugin_timeout' | 'assistant_plugin_offline'
    | 'assistant_connection_failed' | 'assistant_api_rejected' | 'assistant_portal_failed'
    | 'assistant_portal_uncertain', message: string) { super(message); }
}

export function desktopPairCode(owner: string) {
  // This is an account identifier, not a bearer secret. Only the local operator can grant access.
  return createHash('sha256').update(JSON.stringify(['studyagent-desktop-1', studyDataRoot(), owner])).digest('hex').slice(0, 32);
}

const directory = () => join(homedir(), '.studyagent-xiaojiu');
function privateDirectory() {
  try {
    const stat = lstatSync(directory());
    return stat.isDirectory() && !stat.isSymbolicLink() && (process.platform === 'win32' || !(stat.mode & 0o077));
  } catch { return false; }
}
function read(name: string, maxBytes = 512): Record<string, unknown> | null {
  const path = join(directory(), name);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes || stat.nlink !== 1) throw Error('invalid_file');
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('invalid_payload');
  return value as Record<string, unknown>;
}

export function desktopAuthorization(owner: string) {
  try {
    if (!owner || !privateDirectory()) return null;
    const binding = read('account.json');
    return binding?.v === 1 && binding.pairCode === desktopPairCode(owner) && typeof binding.generation === 'string' &&
      /^[a-f0-9-]{36}$/.test(binding.generation) ? {
        generation: binding.generation, portal: binding.portal === 'project' || binding.portal === 'answer' ? binding.portal : null,
        httpsProject: binding.portal === 'project' && binding.httpsProject === true,
      } : null;
  } catch { return null; }
}

// A local, teaching-only grant. Neither a plugin pairing nor the legacy project
// flag can activate the network-facing course and classroom operations.
export function teachingAuthorization(owner: string) {
  try {
    if (!owner || !privateDirectory()) return null;
    const grant = read('teaching.json');
    return grant?.v === 1 && grant.portal === 'teaching' && grant.pairCode === desktopPairCode(owner) &&
      typeof grant.generation === 'string' && /^[a-f0-9-]{36}$/.test(grant.generation) ? grant.generation : null;
  } catch { return null; }
}

export function desktopBinding(owner: string) {
  return desktopAuthorization(owner)?.generation ?? null;
}

export function pluginReady() {
  try {
    if (!privateDirectory()) return false;
    const ping = read('plugin.json');
    return ping?.v === 1 && typeof ping.at === 'number' && Math.abs(Date.now() - ping.at) <= 20_000;
  } catch { return false; }
}

function failure(status?: unknown) {
  switch (status) {
    case 'declined': return new ConnectionError('assistant_plugin_declined', '已在小九 AI 拒绝发送');
    case 'timeout': return new ConnectionError('assistant_plugin_timeout', '等待小九 AI 确认或回复超时');
    case 'workspace-missing': case 'offline': return new ConnectionError('assistant_plugin_offline', '请在小九 AI 打开对应的 StudyAgent 项目和对话插件');
    default: return new ConnectionError('assistant_connection_failed', '本机对话未完成，请核对配对与插件状态');
  }
}

/** The desktop plugin only dispatches after preview and approval. No remotely selectable path, session, model, or host method. */
export async function projectReply(owner: string, session: string, message: string, signal?: AbortSignal) {
  const binding = desktopBinding(owner);
  if (!binding || !session || !message.trim() || message.length > 3000 || signal?.aborted) throw failure();
  if (!pluginReady()) throw failure('offline');
  const id = randomUUID(), root = directory(), createdAt = Date.now(), expiresAt = createdAt + 300_000;
  const conversation = createHash('sha256').update(JSON.stringify([binding, owner, session])).digest('hex');
  const request = { v: 1, id, createdAt, expiresAt, conversation, message,
    projectPath: resolve(process.env.STUDY_XIAOJIU_PROJECT?.trim() || workspaceRoot()) };
  const path = (suffix: string) => join(root, id + suffix);
  try {
    writeFileSync(path('.tmp'), JSON.stringify(request), { flag: 'wx', mode: 0o600 });
    renameSync(path('.tmp'), path('.request.json'));
    while (Date.now() < expiresAt) {
      if (signal?.aborted || desktopBinding(owner) !== binding) throw failure();
      const result = read(id + '.result.json', 3_200_000);
      if (result) {
        if (result.v !== 1 || result.id !== id) throw failure();
        if (result.status !== 'ok') throw failure(result.status);
        if (typeof result.output !== 'string' || !result.output.trim() || result.output.trim().length > 4000) throw failure();
        return result.output.trim();
      }
      if (!pluginReady()) throw failure('offline');
      await delay(350, undefined, { signal });
    }
    throw failure('timeout');
  } catch (error) {
    throw error instanceof ConnectionError ? error : failure();
  } finally {
    if (privateDirectory()) for (const suffix of ['.request.json', '.tmp', '.result.json', '.claim']) {
      try { unlinkSync(path(suffix)); } catch { /* Files are optional. No traversal or deletion of other requests. */ }
    }
  }
}
