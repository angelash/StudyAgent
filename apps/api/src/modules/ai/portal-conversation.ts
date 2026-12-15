import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';

export type PortalLink = { conversationId: string; lastRef: string; remoteId: string };
type Call = (path: string, body?: object) => Promise<unknown>;
const uuid = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const state = z.enum(['queued', 'dispatching', 'running', 'completed']);
const conversation = z.object({
  id: uuid, projectId: z.string(), source: z.literal('desktop'), status: state, remoteId: uuid.nullable(),
});
const selection = z.object({ requestedModelId: z.string().nullable().optional(), turnId: uuid.nullable().optional() });
const receipt = selection.extend({ conversation, requestId: uuid, state });
const message = z.object({
  id: z.number().int().positive().safe(), role: z.enum(['user', 'assistant']), text: z.string(),
  at: z.number().int().nonnegative().safe(), sourceRef: uuid.nullable(),
});
const detail = z.object({
  conversation, current: selection.extend({ kind: z.literal('message'), state, requestId: uuid.optional() }),
  messages: z.array(message).min(1).max(100), nextBefore: z.number().nullable().optional(),
});
type Message = z.infer<typeof message>;

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('portal_conversation_failed');
}

// Desktop replies are keyed by native turn ID. The portal inserts the matching response
// exactly one millisecond after its local outgoing message. Neither a final row nor an
// idle conversation, by itself, establishes which prompt was answered.
function history(rows: Message[]) {
  const refs = new Set<string>();
  const ids = new Set<number>();
  for (const [index, row] of rows.entries()) {
    check(!ids.has(row.id) && (index === 0 || rows[index - 1].at < row.at));
    ids.add(row.id);
    if (row.role === 'user') {
      check(row.sourceRef === null && (index === 0 || rows[index - 1].role === 'assistant'));
    } else {
      check(row.sourceRef && !refs.has(row.sourceRef));
      if (index) check(rows[index - 1].role === 'user' && row.at === rows[index - 1].at + 1);
      refs.add(row.sourceRef);
    }
  }
}

export async function portalConversation(call: Call, projectId: string, requestId: string, text: string,
  prior?: PortalLink, signal?: AbortSignal, desktopModelId?: string): Promise<{ reply: string; link: PortalLink }> {
  try {
    check(/^[a-z][a-z0-9-]{0,31}$/.test(projectId) && uuid.safeParse(requestId).success);
    const input = text.trim();
    const body = { source: 'desktop', requestId, text: input, ...(desktopModelId ? { modelId: desktopModelId } : {}) };
    check(input && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text));
    check(Buffer.byteLength(input) <= 2400 && Buffer.byteLength(JSON.stringify(body)) <= 4096);
    const base = '/projects/' + projectId + '/conversations';
    let remoteId = prior?.remoteId;
    let previous: Message | undefined;
    let outgoing: Message | undefined;
    let response: Message | undefined;
    const invoke = async (path: string, payload?: object) => {
      signal?.throwIfAborted();
      const value = payload ? await call(path, payload) : await call(path);
      signal?.throwIfAborted();
      return value;
    };
    function verify(row: z.infer<typeof conversation>, expectedId?: string) {
      check(row.projectId === projectId && (!expectedId || row.id === expectedId));
      if (remoteId) check(row.remoteId === remoteId);
      if (row.remoteId) remoteId = row.remoteId;
    }

    if (prior) {
      check([prior.conversationId, prior.lastRef, prior.remoteId].every(id => uuid.safeParse(id).success));
      const saved = detail.parse(await invoke(base + '/' + prior.conversationId));
      verify(saved.conversation, prior.conversationId);
      check(saved.current.state === 'completed' && saved.conversation.status === 'completed');
      history(saved.messages);
      previous = saved.messages.at(-1);
      // The public GET does not include request IDs. Do not issue a speculative POST
      // when any additional turn, even an identical question, has already appeared.
      check(previous?.role === 'assistant' && previous.sourceRef === prior.lastRef && previous.text.trim());
    }
    const send = base + (prior ? '/' + prior.conversationId : '') + '/messages';
    const accepted = receipt.parse(await invoke(send, body));
    if (desktopModelId) check(accepted.requestedModelId === desktopModelId);
    const id = accepted.conversation.id;
    verify(accepted.conversation, prior?.conversationId);
    check(accepted.requestId === requestId && accepted.conversation.status === accepted.state);

    for (;;) {
      const page = detail.parse(await invoke(base + '/' + id));
      if (desktopModelId) check(page.current.requestedModelId === desktopModelId && page.current.requestId === requestId);
      verify(page.conversation, id);
      check(page.conversation.status === page.current.state);
      history(page.messages);
      const anchor = previous;
      const before = anchor ? page.messages.findIndex(row =>
        row.id === anchor.id && row.at === anchor.at && row.sourceRef === anchor.sourceRef && row.text === anchor.text) : -1;
      check(anchor ? before >= 0 : page.nextBefore == null);
      const tail = page.messages.slice(before + 1);
      check(tail.length === 1 || tail.length === 2);
      const [user, answer] = tail;
      check(user.role === 'user' && user.text === input);
      if (outgoing) check(user.id === outgoing.id && user.at === outgoing.at);
      outgoing = user;
      if (response) check(answer?.id === response.id && answer.sourceRef === response.sourceRef);
      if (answer) {
        check(answer.role === 'assistant' && answer.at === user.at + 1 && answer.sourceRef);
        response = answer;
      }
      if (page.current.state === 'completed') {
        check(remoteId && answer?.sourceRef && answer.text.trim());
        // Replay the identical request only after matching the full turn. The portal's
        // idempotency receipt, unlike current.state, refers to this exact requestId.
        const final = receipt.parse(await invoke(send, body));
        if (desktopModelId) check(final.requestedModelId === desktopModelId && final.turnId === answer.sourceRef &&
          page.current.turnId === answer.sourceRef);
        verify(final.conversation, id);
        check(final.requestId === requestId && final.state === 'completed' && final.conversation.status === 'completed');
        return { reply: answer.text.trim(), link: { conversationId: id, remoteId, lastRef: answer.sourceRef } };
      }
      await delay(1000, undefined, { signal });
    }
  } catch {
    throw Error(signal?.aborted ? 'portal_conversation_cancelled' : 'portal_conversation_failed');
  }
}
