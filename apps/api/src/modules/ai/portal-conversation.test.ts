import { describe, expect, it, vi } from 'vitest';
import { portalConversation } from './portal-conversation';

const uid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const project = 'studyagent';
const base = '/projects/studyagent/conversations';
const requestId = uid(1), id = uid(2), remoteId = uid(3), ref = uid(4);
const prior = { conversationId: id, remoteId, lastRef: uid(5) };
const text = '请解释平均数。';
const body = { source: 'desktop', requestId, text };
const endpoint = base + '/' + id;
const receipt = (state = 'queued') => ({
  conversation: { id, projectId: project, source: 'desktop', remoteId: state === 'queued' ? null : remoteId, status: state },
  requestId, state,
});
const user = { id: 3, role: 'user', text, at: 20, sourceRef: null };
const answer = { id: 4, role: 'assistant', text: '合成回答', at: 21, sourceRef: ref };
const old = [
  { ...user, id: 1, text: '上一题', at: 10 },
  { ...answer, id: 2, text: '上一条回答', at: 11, sourceRef: prior.lastRef },
];
const page = (messages: object[] = [user, answer], state = 'completed') => ({
  conversation: receipt(state).conversation, current: { kind: 'message', state }, messages, nextBefore: null,
});
const complete = receipt('completed');
const expected = { reply: answer.text, link: { ...prior, lastRef: ref } };
const failure = 'portal_conversation_failed';
const mock = (...steps: unknown[]) => vi.fn(async (_path: string, _body?: object) => {
  if (!steps.length) throw Error('unexpected_call');
  return steps.shift();
});

describe('desktop project conversation using synthetic HTTP receipts', () => {
  it('pins the model and reconciles the final request and native turn across a replay', async () => {
    const modelId = 'gpt-6.3-astra';
    const accepted = { ...receipt(), requestedModelId: modelId };
    const current = { ...page().current, requestedModelId: modelId, requestId, turnId: ref };
    const final = { ...complete, requestedModelId: modelId, turnId: ref };
    const send = (call: ReturnType<typeof mock>) =>
      portalConversation(call, project, requestId, text, undefined, undefined, modelId);
    const call = mock(accepted, { ...page(), current }, final);
    await expect(send(call)).resolves.toEqual(expected);
    expect(call.mock.calls[0][1]).toEqual({ ...body, modelId });
    expect(call.mock.calls[2][1]).toEqual({ ...body, modelId });
    await expect(send(mock(receipt()))).rejects.toThrow(failure);
    await expect(send(mock(accepted, { ...page(), current }, { ...final, turnId: uid(8) }))).rejects.toThrow(failure);
    await expect(send(mock(accepted, { ...page(), current: { ...current, requestedModelId: 'another' } }))).rejects.toThrow(failure);
  });

  it('polls the specific desktop conversation and verifies the exact request before returning', async () => {
    const call = mock(receipt(), page([user], 'running'), page(), complete);
    await expect(portalConversation(call, project, requestId, text)).resolves.toEqual(expected);
    expect(call.mock.calls).toEqual([[base + '/messages', body], [endpoint], [endpoint], [base + '/messages', body]]);
  });

  it('continues only the saved portal and desktop session and only after the saved assistant anchor', async () => {
    const queued = receipt();
    const call = mock(page(old), { ...queued, conversation: { ...queued.conversation, remoteId } }, page([...old, user, answer]), complete);
    await expect(portalConversation(call, project, requestId, text, prior)).resolves.toEqual(expected);
    expect(call.mock.calls).toEqual([[endpoint], [endpoint + '/messages', body], [endpoint], [endpoint + '/messages', body]]);
  });

  it('accepts a matching completed first-send replay without creating a second request id', async () => {
    const call = mock(complete, page(), complete);
    await expect(portalConversation(call, project, requestId, text)).resolves.toEqual(expected);
    expect(call.mock.calls[2]).toEqual(call.mock.calls[0]);
  });

  it('does not send if another turn appeared, even if the extra text matches, or if the session changed', async () => {
    const stored = page(old);
    for (const changed of [
      page([...old, user, answer]), page([...old, user], 'running'), page(old, 'failed'),
      { ...stored, conversation: { ...stored.conversation, remoteId: uid(9) } },
      { ...stored, conversation: { ...stored.conversation, id: uid(9) } },
      { ...stored, conversation: { ...stored.conversation, source: 'assistant' } },
      { ...stored, conversation: { ...stored.conversation, projectId: 'other' } },
    ]) {
      const call = mock(changed);
      await expect(portalConversation(call, project, requestId, text, prior)).rejects.toThrow(failure);
      expect(call.mock.calls).toEqual([[endpoint]]);
    }
  });

  it('rejects a detached, repeated or rewritten anchor during continuation', async () => {
    const queued = receipt('running');
    for (const changed of [
      page(), page([...old, user, { ...answer, sourceRef: prior.lastRef }]),
      page([old[0], { ...old[1], text: 'changed' }, user, answer]),
    ]) {
      const call = mock(page(old), queued, changed);
      await expect(portalConversation(call, project, requestId, text, prior)).rejects.toThrow(failure);
      expect(call).toHaveBeenCalledTimes(3);
    }
  });

  it('rejects mismatched receipts and failed, uncertain or incomplete states', async () => {
    for (const changed of [
      receipt('uncertain'), receipt('failed'), { ...complete, requestId: uid(90) },
      { ...complete, conversation: { ...complete.conversation, source: 'im' } },
      { ...complete, conversation: { ...complete.conversation, projectId: 'another' } },
    ]) {
      const call = mock(changed);
      await expect(portalConversation(call, project, requestId, text)).rejects.toThrow(failure);
      expect(call).toHaveBeenCalledTimes(1);
    }
    for (const changed of [
      page([], 'completed'), page([user]), page([user, answer], 'uncertain'), page([user, answer], 'failed'),
      { ...page(), current: { state: 'running', kind: 'message' } },
      { ...page(), conversation: { ...complete.conversation, source: 'assistant' } },
      { ...page(), conversation: { ...complete.conversation, remoteId: uid(80) } },
      { ...page(), conversation: { ...complete.conversation, id: uid(80) } },
      { ...page(), conversation: { ...complete.conversation, projectId: 'other' } },
    ]) {
      const call = mock(receipt('running'), changed);
      await expect(portalConversation(call, project, requestId, text)).rejects.toThrow(failure);
      expect(call).toHaveBeenCalledTimes(2);
    }
  });

  it('rejects ambiguous question, timing, history, sourceRef and empty output', async () => {
    for (const changed of [
      page([...old, user, answer]), { ...page(), nextBefore: 1 }, page([answer]), page([user, answer, answer]),
      page([{ ...user, text: 'unrelated' }, answer]), page([{ ...user, sourceRef: ref }, answer]),
      page([user, { ...answer, at: user.at + 2 }]), page([user, { ...answer, sourceRef: 'not-a-turn-id' }]),
      page([user, { ...answer, sourceRef: null }]), page([user, { ...answer, text: '   ' }]),
    ]) {
      const call = mock(receipt(), changed);
      await expect(portalConversation(call, project, requestId, text)).rejects.toThrow(failure);
      expect(call).toHaveBeenCalledTimes(2);
    }
  });

  it('requires final idempotency proof on the same project, request and remote session', async () => {
    for (const changed of [
      receipt('running'), { ...complete, requestId: uid(70) },
      { ...complete, conversation: { ...complete.conversation, remoteId: uid(70) } },
      { ...complete, conversation: { ...complete.conversation, id: uid(70) } },
    ]) {
      const call = mock(receipt(), page(), changed);
      await expect(portalConversation(call, project, requestId, text)).rejects.toThrow(failure);
      expect(call).toHaveBeenCalledTimes(3);
    }
  });

  it('does not send invalid paths, identifiers, over-budget or control-bearing input', async () => {
    const call = mock();
    await expect(portalConversation(call, '../other', requestId, text)).rejects.toThrow(failure);
    await expect(portalConversation(call, project, '../request', text)).rejects.toThrow(failure);
    await expect(portalConversation(call, project, requestId, text, { ...prior, conversationId: '../path' })).rejects.toThrow(failure);
    for (const bad of ['', 'a\0b', '字'.repeat(801), '"'.repeat(2300)]) {
      await expect(portalConversation(call, project, requestId, bad)).rejects.toThrow(failure);
    }
    expect(call).not.toHaveBeenCalled();
  });

  it('stops on abort and never surfaces external exceptions', async () => {
    const controller = new AbortController();
    const call = vi.fn(async () => { controller.abort(); return receipt(); });
    await expect(portalConversation(call, project, requestId, text, undefined, controller.signal)).rejects.toThrow('portal_conversation_cancelled');
    expect(call).toHaveBeenCalledTimes(1);
    const failed = async () => { throw Error('DO NOT LEAK'); };
    await expect(portalConversation(failed, project, requestId, text)).rejects.toThrow(/^portal_conversation_failed$/);
  });
});
