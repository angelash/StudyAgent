'use client';
import { apiRequest, invalidateReadAccess, onApiChange } from './api';
import { taskRequest } from './model-task-feedback';

// Account-wide lists share a read. Other lists also follow the visible learning
// context so a late response cannot populate a different learner or subject.
export type SharedReadScope = {
  actorId?: string;
  studentId?: string;
  subject?: string;
  accessVersion?: string | number;
};
type Entry = { at: number; settled: boolean; pending: Promise<unknown>; selection: number };
const entries = new Map<string, Entry>();
const accountLists = new Set(['/learning/students', '/learning/classroom/catalog', '/ai/models', '/ai/model-status']);
export const SHARED_RESOURCE_MAX_AGE_MS = 5000;
let accessGeneration = 0;
let selectionGeneration = 0;
let lastSelection = '';
let actor = '';

export function resetSharedResources() { invalidateReadAccess(); }

export function setSharedIdentity(user: { id: string; role: string; studentId?: string } | null) {
  actor = user ? JSON.stringify([user.id, user.role, user.studentId]) : '';
  resetSharedResources();
}

onApiChange(kind => {
  // Ordinary saves refresh the next read without breaking concurrent requests.
  entries.clear();
  if (kind === 'write') return;
  if (kind === 'identity') actor = '';
  accessGeneration++;
  lastSelection = '';
});

function selection(path: string) {
  if (typeof window === 'undefined' || accountLists.has(path.split('?')[0])) return 0;
  const query = new URLSearchParams(window.location?.search);
  const independent = query.get('courseScope') === 'adult' || query.get('audience') === 'independent';
  const next = JSON.stringify([independent, query.get('student') ?? query.get('studentId'), query.get('subject')]);
  if (next !== lastSelection) {
    lastSelection = next;
    selectionGeneration++;
    for (const [key, entry] of entries) if (entry.selection) entries.delete(key);
  }
  return selectionGeneration;
}

function aborted() { return new DOMException('The operation was aborted.', 'AbortError'); }

export function sharedRequest<T>(path: string, options: { signal?: AbortSignal; maxAgeMs?: number; scope?: SharedReadScope; refresh?: boolean } = {}): Promise<T> {
  const { signal, maxAgeMs = SHARED_RESOURCE_MAX_AGE_MS, scope } = options;
  if (signal?.aborted) return Promise.reject(aborted());
  const generation = accessGeneration, selected = selection(path);
  const key = JSON.stringify([actor, selected, scope?.actorId, scope?.studentId, scope?.subject, scope?.accessVersion, path]);
  let entry = entries.get(key);
  // An explicit refresh can supersede an in-flight directory read from before a pairing change.
  if (options.refresh || !entry || (entry.settled && Date.now() - entry.at >= maxAgeMs)) {
    const created: Entry = { at: Date.now(), settled: false, pending: Promise.resolve(), selection: selected };
    // The shared read is not tied to one consumer's signal: another consumer may still be waiting.
    const read = /^\/ai\/(?:models|model-status)(?:\?|$)/.test(path) ? taskRequest : apiRequest;
    created.pending = read<unknown>(path).then(
      value => { created.settled = true; created.at = Date.now(); return value; },
      error => { if (entries.get(key) === created) entries.delete(key); throw error; },
    );
    entries.set(key, created);
    entry = created;
  }
  // Each consumer gets its own copy, so one page mutating its rows cannot change another's.
  const result = entry.pending.then(value => {
    if (generation !== accessGeneration || selected !== selection(path)) throw aborted();
    return structuredClone(value) as T;
  });
  if (!signal) return result;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(aborted());
    signal.addEventListener('abort', stop, { once: true });
    result.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}
