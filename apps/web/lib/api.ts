'use client';

import { loadWebEnv } from '@study-agent/config';
import { desktopProjectOrigin } from './desktop-project-route';

const webEnv = loadWebEnv({
  NEXT_PUBLIC_API_BASE_URL: process.env.NEXT_PUBLIC_API_BASE_URL,
});

export const apiBaseUrl = webEnv.NEXT_PUBLIC_API_BASE_URL;
let sessionToken: string | null = null;
// Only a confirmed /auth/me result may supply the default actor. The server
// compares this with the authenticated owner before executing the operation.
let requestActor: { id: string; verify: () => void } | undefined;
export function bindRequestActor(id: string | undefined, verify: () => void) {
  requestActor = id && typeof window !== 'undefined' ? { id, verify } : undefined;
}
export type ApiChange = 'write' | 'identity' | 'access';
const changeListeners = new Set<(kind: ApiChange) => void>();
let accessRevision = 0;

// Shared read caches listen here: any write or sign-in change makes earlier reads stale.
export function onApiChange(listener: (kind: ApiChange) => void) {
  changeListeners.add(listener);
  return () => { changeListeners.delete(listener); };
}

function announceChange(kind: ApiChange) {
  if (kind === 'identity') requestActor = undefined;
  if (kind !== 'write') accessRevision++;
  for (const listener of changeListeners) listener(kind);
}

export function invalidateReadAccess() { announceChange('access'); }

function changeForWrite(path: string): ApiChange {
  if (/^\/auth\/(login|learning-code|register|logout)$/.test(path)) return 'identity';
  if (/^\/students\/[^/]+\/(reviewers(?:\/[^/]+\/revoke)?|learning-access(?:\/sessions\/[^/]+\/revoke)?|settings)$/.test(path)
    || /^\/parents\/[^/]+\/bindings$/.test(path)
    || /^\/privacy\/(account|students\/[^/]+)\/delete$/.test(path)) return 'access';
  return 'write';
}

export function getAuthToken() {
  if (typeof window === 'undefined') {
    return null;
  }
  return sessionToken;
}

export function setAuthToken(token: string) {
  if (typeof window === 'undefined') {
    return;
  }
  sessionToken = token;
  announceChange('identity');
  window.localStorage.removeItem('study_agent_token');
}

export function setCurrentUser(user: unknown) {
  if (typeof window === 'undefined') {
    return;
  }
  window.sessionStorage.setItem('study_agent_user', JSON.stringify(user));
  window.localStorage.removeItem('study_agent_user');
}

export function getCurrentUser<T>() {
  if (typeof window === 'undefined') {
    return null;
  }
  const raw = window.sessionStorage.getItem('study_agent_user');
  try { return raw ? (JSON.parse(raw) as T) : null; } catch { return null; }
}

export class ApiRequestError extends Error {
  constructor(message: string, readonly status: number,readonly code?:string,readonly details?:Record<string,unknown>) { super(message); this.name = 'ApiRequestError'; }
}

// Keep file uploads, audio and binary reads on the same identity boundary as JSON requests.
// The browser must supply multipart boundaries and leave binary responses untouched.
export function apiResponse(path: string, options: RequestInit = {}): Promise<Response> {
  return sendRequest(path, options, false);
}

async function sendRequest(path: string, options: RequestInit, json: boolean, token?: string | null): Promise<Response> {
  // Callers may inject a token for tests or alternate clients. Otherwise use
  // the token received at login so cross-origin API deployments do not depend
  // solely on SameSite cookies.
  const active = getAuthToken();
  const bearer = token === undefined ? active : token;
  const route = path.split('?')[0];
  const headers = new Headers(options.headers);
  const bootstrap = /^\/auth\/(me|login|register|learning-code|registration)\/?$/.test(route);
  // Some older pages pass getAuthToken() explicitly, including null for a cookie-only tab.
  const sessionClient = (token == null || token === active) && !headers.has('Authorization');
  const actor = !bootstrap && sessionClient ? requestActor : undefined;
  // Recovery and alternate clients can intentionally specify a different owner.
  if (actor && !headers.has('X-Study-Actor')) headers.set('X-Study-Actor', actor.id);
  const ownRequest = sessionClient && (!actor || headers.get('X-Study-Actor') === actor.id);
  if (bearer && !headers.has('Authorization')) headers.set('Authorization', 'Bearer ' + bearer);
  if (json && !headers.has('Content-Type') && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  const revision = accessRevision;
  const writes = !['GET', 'HEAD'].includes((options.method ?? 'GET').toUpperCase());
  const direct = !apiBaseUrl && typeof window !== 'undefined'
    ? desktopProjectOrigin(window.location.origin, process.env.NEXT_PUBLIC_STUDY_LOOPBACK_PORTS ?? '', path, options)
    : '';
  const response = await fetch(`${direct || apiBaseUrl}/api${path}`, {
    ...options,
    ...(direct ? { redirect: 'error' as const } : {}),
    credentials: 'include',
    headers,
  }).catch((error: Error) => {
    if (writes && json) announceChange('write');
    if (!json || error.name === 'AbortError') throw error;
    throw new Error('暂时无法连接学习服务，请检查网络后重试。已保存的数据会保留。');
  });

  // A denied private read invalidates outstanding data for this browser session.
  // Unrelated failures (e.g. a rejected AI request) do not revoke learner access.
  const denied = response.status === 401 || response.status === 403 &&
    /^\/(auth\/me|students|diagnostics|learning\/(students|source-courses|classroom\/catalog|studio\/overview|home))(\/|$)/.test(route);
  if (denied && ownRequest && revision === accessRevision) invalidateReadAccess();
  else if (writes && json) announceChange(response.ok ? changeForWrite(route) : 'write');
  if (actor && actor === requestActor && ownRequest && [401, 403].includes(response.status)) {
    actor.verify();
  }

  return response;
}

export async function apiRequest<T>(path: string, options: RequestInit = {}, token?: string | null): Promise<T> {
  const response = await sendRequest(path, options, true, token);
  let payload:
    | {
        data: T;
        error: { code: string; message: string; details?:Record<string,unknown> } | null;
      }
    | null = null;

  try {
    payload = (await response.json()) as {
      data: T;
      error: { code: string; message: string; details?:Record<string,unknown> } | null;
    };
  } catch {
    payload = null;
  }

  if (!response.ok || payload?.error) {
    const details=payload?.error?.details;
    throw new ApiRequestError(payload?.error?.message ?? `Request failed: ${response.status}`, response.status,payload?.error?.code,
      details&&typeof details==='object'&&!Array.isArray(details)?details:undefined);
  }

  if (!payload) {
    throw new Error(`Request failed: ${response.status}`);
  }

  return payload.data;
}
