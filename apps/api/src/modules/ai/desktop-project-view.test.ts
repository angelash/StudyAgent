import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { desktopProjectView } from './desktop-project-view';

const sessionTime = new Date(2026, 0, 31, 23, 59, 59, 900).getTime();
const hex = sessionTime.toString(16).padStart(12, '0');
const remoteId = hex.slice(0, 8) + '-' + hex.slice(8) + '-7abc-8def-123456781234';
const link = { remoteId, conversationId: randomUUID(), lastRef: randomUUID() };
const previous = { ...link, lastRef: randomUUID() };
const requested = 'gpt-6.3-astra', actual = 'synthetic-2';
const record = (type: string, payload: object) => JSON.stringify({ timestamp: '2026', ordinal: 1, type, payload }) + '\n';
const meta = record('session_meta', { id: remoteId, base_instructions: 'test-only hidden data' });
const context = (model: string, turn = link.lastRef) => record('turn_context', { model, turn_id: turn });
let home: string;
function log(body: string, time = '00-00-00') {
  const dir = join(home, 'sessions', '2026', '02', '01');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'rollout-2026-02-01T' + time + '-' + remoteId + '.jsonl');
  writeFileSync(path, body);
  return path;
}
const view = () => desktopProjectView('parent', requested, () => {}, () => link);
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'project-runtime-test-'));
  vi.stubEnv('CODEX_HOME', home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe('project receipt projection', () => {
  it('matches both native IDs around midnight, reports actual differences and omits private values', async () => {
    log(meta + context('synthetic-1', previous.lastRef) + record('response_item', { text: context('forged') }) +
      context(actual) + context(actual) + context('irrelevant', randomUUID()));
    const [now, old] = await Promise.all([view(), desktopProjectView('admin', undefined, () => {}, () => previous)]);
    expect(now).toEqual({ desktopModelId: requested, projectReceipt: {
      sessionRef: remoteId.slice(-8), turnRef: link.lastRef.slice(-8), requestedModelId: requested, runtimeModelId: actual,
    } });
    expect(old).toEqual({ projectReceipt: {
      sessionRef: remoteId.slice(-8), turnRef: previous.lastRef.slice(-8), requestedModelId: null, runtimeModelId: 'synthetic-1',
    } });
  });
  it('revalidates after reading metadata, including on cache hits, without granting students access', async () => {
    log(meta + context(actual));
    expect((await view()).projectReceipt?.runtimeModelId).toBe(actual);
    const receipt = vi.fn(() => link);
    const revoked = () => { throw Error('revoked'); };
    expect(await desktopProjectView('parent', requested, revoked, receipt)).toEqual({ desktopModelId: requested });
    expect(await desktopProjectView('student', requested, () => {}, receipt)).toEqual({});
    expect(receipt).not.toHaveBeenCalled();
    const check = vi.fn(revoked).mockImplementationOnce(() => undefined as never);
    expect(await desktopProjectView('admin', requested, check, receipt)).toEqual({ desktopModelId: requested });
    expect(check).toHaveBeenCalledTimes(2);
    expect(await desktopProjectView('admin', requested, () => {}, () => ({ ...link, remoteId: '../file' })))
      .toEqual({ desktopModelId: requested });
  });
  it.each([
    ['missing turn', meta + context(actual, previous.lastRef)],
    ['conflict', meta + context(actual) + context(requested)],
    ['wrong session', record('session_meta', { id: randomUUID() }) + context(actual)],
    ['malformed model', meta + context('invalid/path')],
    ['incomplete record', meta + context(actual) + '{'],
  ])('keeps the request distinct from unknown runtime on %s', async (_, body) => {
    log(body);
    expect((await view()).projectReceipt).toMatchObject({ requestedModelId: requested, runtimeModelId: null });
  });
  it('rejects ambiguous, hard-linked and oversized logs', async () => {
    const body = meta + context(actual), file = log(body);
    const duplicate = log(body, '00-00-01');
    expect((await view()).projectReceipt?.runtimeModelId).toBeNull();
    rmSync(duplicate);
    const alias = join(home, 'copy');
    linkSync(file, alias);
    expect((await view()).projectReceipt?.runtimeModelId).toBeNull();
    rmSync(alias);
    truncateSync(file, 17 * 1024 * 1024);
    expect((await view()).projectReceipt?.runtimeModelId).toBeNull();
  });
});
