import type { AssistantMessage, InMemoryStoreService } from '../../infrastructure/in-memory-store.service';
export function hiddenReply(row: AssistantMessage) {
  return row.sender === 'assistant' && (row.reviewStatus === 'pending' || row.reviewStatus === 'withdrawn');
}

/** Retain original identifiers for navigation and grading history. Don't copy reviewer details into a chat. */
export function displayReply(row: AssistantMessage): Omit<AssistantMessage,'moderation'> {
  const {moderation:_review,...message} = row;
  if (!hiddenReply(row)) return message;
  const {id,sessionId,sender,createdAt,inReplyTo,reviewStatus} = row;
  return { id, sessionId, sender, createdAt, inReplyTo, reviewStatus,
    content: reviewStatus === 'pending' ? '这条回答正在等待人工复核。' : '这条回答已撤回。' };
}

export function portalIncludesHiddenReply(store:InMemoryStoreService, sessionId:string, conversationId:string) {
  const hidden = new Set(store.select('assistantMessages',{sessionId,reviewStatus:['pending','withdrawn']}).map(row=>row.id));
  return hidden.size>0 && store.select('assistantTurns',{sessionId}).some(turn=>
    turn.portalLink?.conversationId===conversationId && !!turn.assistantMessageId && hidden.has(turn.assistantMessageId));
}

/** Also exclude the paired question from subsequent provider history. */
export function reusableConversation(messages: AssistantMessage[]) {
  const questions = new Set(messages.filter(hiddenReply).map(row=>row.inReplyTo));
  return messages.filter(row=>!hiddenReply(row) && !questions.has(row.id)).map(displayReply);
}
