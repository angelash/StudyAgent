import { constants } from 'node:fs';
import { lstat, open, readlink, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, relative } from 'node:path';
import type { DesktopProjectView } from '@study-agent/contracts';
import type { PortalLink } from './portal-conversation';
import { desktopModelSchema } from './xiaojiu-portal';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const maxLogBytes = 16 * 1024 * 1024;
type Models = Map<string, string | null>;

// Xiaojiu relocates the sessions root with a local Windows junction. Accept
// that one explicit mapping, never a nested redirection or network share.
async function sessionsRoot(home: string) {
  if (!(await lstat(home)).isDirectory()) return;
  const root = join(home, 'sessions'), info = await lstat(root);
  if (info.isDirectory()) return root;
  if (process.platform !== 'win32' || !info.isSymbolicLink()) return;
  const target = await readlink(root);
  if (!/^[A-Za-z]:[\\/]/.test(target) || basename(target) !== 'sessions') return;
  const mapped = await realpath(target);
  if (relative(target, mapped) === '' && (await lstat(mapped)).isDirectory()) return mapped;
}

function optionalStat(file: string) {
  return lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

// Native session UUIDv7 timestamps precede the desktop's rollout file creation by
// a few seconds. Try only those exact names, never enumerate the sessions directory.
async function sessionFile(home: string, session: string) {
  const root = await sessionsRoot(home);
  if (!root) return;
  const time = Number.parseInt(session.slice(0, 13).replace('-', ''), 16);
  let match: string | undefined;
  const checked = new Set<string>();
  for (let lag = 0; lag <= 5; lag++) {
    const date = new Date(time + lag * 1000);
    const stamp = new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
    let folder = root;
    let missing = false;
    for (const part of stamp.slice(0, 10).split('-')) {
      folder = join(folder, part);
      if (checked.has(folder)) continue;
      const stat = await optionalStat(folder);
      if (!stat) { missing = true; break; }
      if (!stat.isDirectory() || stat.isSymbolicLink()) return;
      checked.add(folder);
    }
    if (missing) continue;
    const file = join(folder, 'rollout-' + stamp.replaceAll(':', '-') + '-' + session + '.jsonl');
    const stat = await optionalStat(file);
    if (!stat) continue;
    if (match || !stat.isFile() || stat.nlink !== 1 || stat.size > maxLogBytes) return;
    match = file;
  }
  return match;
}

// Read only desktop metadata records for the verified session. Skip message
// payloads. A second conflicting turn_context never counts as verification.
function metadata(log: Buffer, session: string, turns: Set<string>) {
  const result: Models = new Map();
  for (let start = 0; start < log.length;) {
    const end = log.indexOf(10, start);
    if (end === -1) return;
    const header = log.toString('utf8', start, Math.min(start + 256, end));
    const type = /^\s*\{\s*(?:"(?:timestamp|ordinal)"\s*:\s*(?:"[^"]*"|\d+)\s*,\s*)*"type"\s*:\s*"([^"]+)"/.exec(header)?.[1];
    if (!type || (start === 0) !== (type === 'session_meta')) return;
    if (type === 'session_meta' || type === 'turn_context') {
      if (end - start > 512 * 1024) return;
      const row = JSON.parse(log.toString('utf8', start, end));
      if (row.type !== type || !row.payload) return;
      if (type === 'session_meta' && row.payload.id !== session) return;
      const turn = row.payload.turn_id;
      if (type === 'turn_context' && turns.has(turn)) {
        const parsed = desktopModelSchema.safeParse(row.payload.model);
        const model = parsed.success ? parsed.data : null;
        result.set(turn, result.has(turn) && result.get(turn) !== model ? null : model);
      }
    }
    start = end + 1;
  }
  return result;
}

async function readModels(home: string, session: string, turns: Set<string>) {
  const file = await sessionFile(home, session);
  if (!file) return;
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > maxLogBytes) return;
    const log = Buffer.alloc(stat.size);
    for (let start = 0; start < log.length;) {
      const { bytesRead } = await handle.read(log, start, log.length - start, start);
      if (!bytesRead) return;
      start += bytesRead;
    }
    const after = await handle.stat();
    if (after.size === stat.size && after.mtimeMs === stat.mtimeMs) return metadata(log, session, turns);
  } finally { await handle.close(); }
}

// History pages can include dozens of turns from one session. Combine their
// reads and retain only verified identifiers, never log text or prompts.
const pending = new Map<string, { turns: Set<string>; result: Promise<Models | undefined> }>();
const recent = new Map<string, { model: string; until: number }>();
async function runtimeModel({ remoteId, lastRef }: PortalLink) {
  const home = process.env.CODEX_HOME;
  if (!home || !isAbsolute(home) || /^[/\\]{2}/.test(home) || remoteId[14] !== '7') return null;
  const key = JSON.stringify([home, remoteId]), item = key + lastRef;
  const cached = recent.get(item);
  if (cached && cached.until > Date.now()) return cached.model;
  let active = pending.get(key);
  if (!active) {
    if (pending.size >= 3) return null;
    const turns = new Set<string>();
    active = { turns, result: readModels(home, remoteId, turns).catch(() => undefined).finally(() => pending.delete(key)) };
    pending.set(key, active);
  }
  active.turns.add(lastRef);
  const model = (await active.result)?.get(lastRef) ?? null;
  if (model) {
    if (recent.size >= 256) recent.delete(recent.keys().next().value!);
    recent.set(item, { model, until: Date.now() + 30_000 });
  }
  return model;
}

/** Call only for an owned project turn. The link comes from a matched server
 * receipt, never from a browser argument. Revoking a grant also hides cached results. */
export async function desktopProjectView(role: string, requested: string | undefined,
  checkGrant: () => void, receipt: () => PortalLink | undefined): Promise<DesktopProjectView> {
  if (!['admin', 'parent'].includes(role) || (requested !== undefined && !desktopModelSchema.safeParse(requested).success)) return {};
  const fields = requested ? { desktopModelId: requested } : {};
  try {
    checkGrant();
    const link = receipt();
    if (!link || ![link.remoteId, link.lastRef, link.conversationId].every(id => typeof id === 'string' && uuid.test(id))) return fields;
    const runtimeModelId = await runtimeModel(link);
    checkGrant();
    return { ...fields, projectReceipt: { sessionRef: link.remoteId.slice(-8), turnRef: link.lastRef.slice(-8),
      requestedModelId: requested ?? null, runtimeModelId } };
  } catch { return fields; }
}
