import { lstatSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { isAbsolute, join } from 'node:path';

export class PortalHttpError extends Error {
  constructor(readonly status = 0) { super('portal_request_failed'); }
}

// The portal's documented terminal credential. No desktop plugin key, browser cookie or arbitrary credential path.
export function portalCredential() {
  let token = process.env.XIAOJIU_PORTAL_TOKEN?.trim();
  if (!token && process.platform === 'win32') {
    const root = process.env.LOCALAPPDATA;
    if (!root || !isAbsolute(root)) return;
    try {
      const folder = join(root, 'XiaojiuProjectPortal'), file = join(folder, 'owner.key');
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128 || !lstatSync(folder).isDirectory()) return;
      token = readFileSync(file, 'utf8').trim();
    } catch { return; }
  }
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : undefined;
}

/** Fixed IPv4 loopback. No redirects, environment proxies, external URLs or browser-selected endpoints. */
export async function portalHttp(token: string, path: string, signal: AbortSignal, body?: object, key?: string): Promise<unknown> {
  if (!/^\/(?:assistant|projects|session)(?:\/[a-z0-9-]+)*$/.test(path)) throw new PortalHttpError();
  const data = body ? Buffer.from(JSON.stringify(body)) : undefined;
  if (data && data.length > 4096) throw new PortalHttpError(413);
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
  timeout.throwIfAborted();
  return new Promise((accept, reject) => {
    const fail = () => reject(new PortalHttpError());
    const req = request({
      hostname: '127.0.0.1', port: 17396, path: '/api/v1' + path, agent: false, signal: timeout,
      method: data ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, ...(key ? { 'Idempotency-Key': key } : {}),
        ...(data ? { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length } : {}) },
    }, res => {
      res.on('error', fail);
      const status = res.statusCode ?? 0;
      if ((status !== 200 && status !== 202) || res.headers['content-type']?.split(';')[0] !== 'application/json') {
        reject(new PortalHttpError(status));
        res.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 4_194_304) { fail(); res.destroy(); return; }
        chunks.push(chunk);
      });
      res.on('end', () => {
        try {
          if (!res.complete) return fail();
          accept(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))));
        } catch { fail(); }
      });
    });
    req.on('error', fail);
    req.end(data);
  });
}
