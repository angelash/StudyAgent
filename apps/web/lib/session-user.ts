'use client';
import { useSyncExternalStore } from 'react';
import { ApiRequestError, apiRequest, bindRequestActor, getAuthToken } from './api';
import { resetSharedResources, setSharedIdentity } from './shared-resource';
export type SessionUser = { id: string; role: string; displayName: string; principal: string; studentId?: string };
type SessionSnapshot = {
  status: 'initial' | 'checking' | 'authenticated' | 'anonymous' | 'unavailable';
  user: SessionUser | null | undefined;
};
const initial: SessionSnapshot = { status: 'initial', user: undefined };
let snapshot = initial;
let pending: Promise<void> | undefined;
let controller: AbortController | undefined;
let generation = 0;
const listeners = new Set<() => void>();
function notify() { for (const listener of listeners) listener(); }
function validUser(user: SessionUser) {
  return user && ['id', 'role', 'displayName', 'principal'].every(key => typeof user[key as keyof SessionUser] === 'string');
}
// A different tab can replace the HTTP-only session cookie without changing
// this tab's React state. A same-owner check must leave the open draft mounted.
let checking: AbortController | undefined;
async function checkSessionOwner() {
  const current = snapshot.user;
  if (!current || pending || checking) return;
  const check = new AbortController();
  checking = check;
  try {
    const next = await apiRequest<SessionUser>('/auth/me', { signal: check.signal, cache: 'no-store' }, getAuthToken());
    if (!validUser(next) || next.id === current.id && next.role === current.role && next.studentId === current.studentId) return;
  } catch (error) {
    // Network failures do not establish a different identity. Protected API
    // calls still carry the expected actor and cannot be retried as someone else.
    if (!(error instanceof ApiRequestError) || ![401, 403].includes(error.status)) return;
  } finally {
    if (checking === check) checking = undefined;
  }
  if (!check.signal.aborted && snapshot.user === current) void refreshSessionUser();
}
export function refreshSessionUser() {
  const revision = ++generation;
  checking?.abort(); checking = undefined;
  controller?.abort();
  const request = new AbortController();
  controller = request;
  // Re-confirmation unloads private workspaces. Never restore cached identity.
  snapshot = { status: 'checking', user: undefined };
  setSharedIdentity(null);
  pending = (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const user = await apiRequest<SessionUser>('/auth/me', { signal: request.signal });
        if (!validUser(user)) throw new Error('Invalid identity response');
        if (revision === generation) snapshot = { status: 'authenticated', user };
        return;
      } catch (error) {
        if (revision !== generation || request.signal.aborted) return;
        if (error instanceof ApiRequestError && [401, 403].includes(error.status)) {
          snapshot = { status: 'anonymous', user: null };
          return;
        }
        if (attempt === 0) await new Promise<void>(resolve => setTimeout(resolve, 200));
        else snapshot = { status: 'unavailable', user: undefined };
        if (revision !== generation || request.signal.aborted) return;
      }
    }
  })().finally(() => {
    if (revision === generation) {
      bindRequestActor(snapshot.user?.id, checkSessionOwner);
      setSharedIdentity(snapshot.user ?? null);
      pending = undefined; controller = undefined; notify();
    }
  });
  notify();
  return pending;
}

// Returning from the browser's back-forward cache restores a frozen JS heap.
// Reconfirm the account before reusing a private workspace in that heap.
if (typeof window !== 'undefined') {
  window.addEventListener('pageshow', event => {
    if (event.persisted) void refreshSessionUser();
  });
  window.addEventListener('online', resetSharedResources);
  window.addEventListener('focus', () => { if (!getAuthToken()) void checkSessionOwner(); });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Mounting a consumer must not restart an exhausted connection retry loop.
  if (snapshot.status === 'initial' && !pending) void refreshSessionUser();
  return () => { listeners.delete(listener); };
}
export function useSessionUser() { return useSyncExternalStore(subscribe, () => snapshot.user, () => undefined); }
export function useSessionStatus() { return useSyncExternalStore(subscribe, () => snapshot, () => initial); }
