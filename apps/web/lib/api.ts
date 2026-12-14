'use client';

import { loadWebEnv } from '@study-agent/config';

const webEnv = loadWebEnv({
  NEXT_PUBLIC_API_BASE_URL: process.env.NEXT_PUBLIC_API_BASE_URL,
});

export const apiBaseUrl = webEnv.NEXT_PUBLIC_API_BASE_URL;
let sessionToken: string | null = null;
export type ApiChange = 'write' | 'identity' | 'access';
const changeListeners = new Set<(kind: ApiChange) => void>();
let accessRevision = 0;

// Shared read caches listen here: any write or sign-in change makes earlier reads stale.
export function onApiChange(listener: (kind: ApiChange) => void) {
  changeListeners.add(listener);
  return () => { changeListeners.delete(listener); };
}

function announceChange(kind: ApiChange) {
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

export async function apiRequest<T>(path: string, options: RequestInit = {}, token?: string | null): Promise<T> {
  // Callers may inject a token for tests or alternate clients. Otherwise use
  // the token received at login so cross-origin API deployments do not depend
  // solely on SameSite cookies.
  const bearer = token === undefined ? getAuthToken() : token;
  const revision = accessRevision;
  const writes = !['GET', 'HEAD'].includes((options.method ?? 'GET').toUpperCase());
  const response = await fetch(`${apiBaseUrl}/api${path}`, {
    ...options,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      ...(options.headers ?? {}),
    },
  }).catch((error: Error) => {
    if (writes) announceChange('write');
    if (error.name === 'AbortError') throw error;
    throw new Error('暂时无法连接学习服务，请检查网络后重试。已保存的数据会保留。');
  });

  // A denied private read invalidates outstanding data for this browser session.
  // Unrelated failures (e.g. a rejected AI request) do not revoke learner access.
  const route = path.split('?')[0];
  const denied = response.status === 401 || response.status === 403 &&
    /^\/(auth\/me|students|diagnostics|learning\/(students|source-courses|classroom\/catalog|studio\/overview|home))(\/|$)/.test(route);
  if (denied && token === undefined && revision === accessRevision) invalidateReadAccess();
  else if (writes) announceChange(response.ok ? changeForWrite(route) : 'write');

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
