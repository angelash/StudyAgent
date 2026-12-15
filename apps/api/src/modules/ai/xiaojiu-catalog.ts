import { lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { profileSettings } from './xiaojiu-profile';

type Source = { kind: 'configured' | 'xiaojiu-cache'; file: string };
type Row = { id: string; label: string; description: string; inputModalities: string[] };
type Snapshot = { source?: Source; rows?: Row[]; syncedAt?: string; stale: boolean };
const maxCatalogBytes = 8 * 1024 * 1024;
function stamp(file: string) {
  const info = lstatSync(file, { throwIfNoEntry: false, bigint: true });
  if (!info) return '';
  if (!info.isFile() || info.isSymbolicLink()) throw Error('not a regular file');
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
}

// The local binding command atomically replaces these files. Observe metadata only.
// In particular, the operator shell may have a different CODEX_HOME from the API.
export function bindingStamp() {
  const folder = join(homedir(), '.studyagent-xiaojiu');
  try { return stamp(join(folder, 'account.json')) + '/' + stamp(join(folder, 'teaching.json')); }
  catch { return 'unavailable'; }
}

function discover(home: string, override: string | undefined, gateway: boolean): Source | undefined {
  if (override) return { kind: 'configured', file: resolve(override) };
  const { tables, string } = profileSettings(resolve(home, 'config.toml'));
  const config = tables.get('');
  const explicit = string(config?.get('model_catalog_json'));
  if (explicit) return { kind: 'configured', file: resolve(home, explicit) };
  // A normal ChatGPT/Codex installation also has models_cache.json. Only a
  // confirmed Xiaojiu provider in the running gateway profile owns this list.
  if (gateway && ['jiuwork', 'xiaojiu'].includes(string(config?.get('model_provider')) ?? ''))
    return { kind: 'xiaojiu-cache', file: resolve(home, 'models_cache.json') };
}

function publicText(value: unknown, max: number) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
}

function projectRows(file: string): Row[] {
  const info = lstatSync(file);
  if (!info.isFile() || info.size > maxCatalogBytes || !info.size) throw Error('invalid catalog');
  const bytes = readFileSync(file);
  if (bytes.length !== info.size) throw Error('catalog changed');
  const rows = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''))?.models;
  if (!Array.isArray(rows) || !rows.length || rows.length > 2000) throw Error('invalid model list');
  const seen = new Set<string>();
  const result: Row[] = [];
  for (const item of rows) {
    const id = typeof item?.slug === 'string' ? item.slug.trim() : '';
    if (!/^[a-z0-9][a-z0-9._:-]{0,179}$/i.test(id) || /^(?:auto$|api-|personal-|teaching-)/i.test(id) ||
        item.supported_in_api === false || item.visibility === 'hide' || seen.has(id)) continue;
    seen.add(id);
    const label = publicText(item.display_name, 180) || id;
    const modes = Array.isArray(item.input_modalities)
      ? item.input_modalities.filter((value: unknown) => typeof value === 'string' && /^[a-z]{1,24}$/.test(value)) : [];
    result.push({ id, label, description: publicText(item.description, 500) || label,
      inputModalities: modes.length ? [...new Set<string>(modes)] : ['text'] });
  }
  // Only the projected fields above enter memory. Never forward profile identity,
  // model instructions, etags or the original cache to the browser or a CLI override.
  return result;
}

export class XiaojiuCatalogReader {
  private scope?: string;
  private version?: string;
  private value?: Snapshot;

  read(home: string, gateway: boolean, force = false): Snapshot {
    const override = process.env.XIAOJIU_MODEL_CATALOG?.trim();
    let key: string | undefined;
    try {
      key = JSON.stringify([home, override, gateway, override ? '' : stamp(resolve(home, 'config.toml'))]);
      if (key !== this.scope) {
        this.value = undefined;
        this.scope = undefined;
        this.version = undefined;
        this.value = { source: discover(home, override, gateway), stale: false };
        this.scope = key;
      }
      const source = this.value?.source;
      if (!source) return { stale: false };
      const version = stamp(source.file);
      if (!force && this.value && version === this.version) return this.value;
      const rows = projectRows(source.file);
      if (stamp(source.file) !== version) throw Error('catalog replaced');
      this.version = version;
      return this.value = { source, rows, syncedAt: new Date().toISOString(), stale: false };
    } catch {
      // An interrupted client update must not merge stale built-ins into a live
      // directory or carry the last known list across a profile/config change.
      this.version = undefined;
      return { ...(key && key === this.scope ? this.value : undefined), stale: true };
    }
  }
}
