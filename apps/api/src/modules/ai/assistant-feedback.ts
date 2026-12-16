import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import type { AssistantFeedback, AssistantHistoryMessage } from '@study-agent/contracts';
import type { AssistantMessage, InMemoryStoreService } from '../../infrastructure/in-memory-store.service';
import { assertCourseAssessmentAvailable } from './assistant-course-context';
import { isPersonal } from './assistant-connections';
import { assistantDigest, type AssistantPreparation, type AssistantTurnRecord, type RenderedAssistantReply } from './assistant-turn-record';
import { assistantQuestions } from './assistant-feedback-protocol';
import { displayReply, hiddenReply } from './reply-review';

const id=z.string().min(1).max(180);
export const feedbackSchema=z.object({messageId:id,action:z.enum(['example','practice'])}).strict();
const base={messageId:id, questionId:id, requestKey:z.string().min(8).max(180)};
export const quickSchema=z.discriminatedUnion('action',[
  z.object({...base,action:z.literal('hint')}).strict(),
  z.object({...base,action:z.literal('answer'),selectedIndex:z.number().int().min(0).max(2)}).strict()
]);

/** Only reusable, same-channel teaching can be sent. Recheck in each worker transaction. */
export function feedbackSource(store:InMemoryStoreService,prepared:AssistantPreparation,feedback:AssistantFeedback) {
  const {session,modelId,execution}=prepared;
  if (!['studio','classroom','student_home','course'].includes(session.pageContext) || !['xiaojiu','direct-api'].includes(execution) ||
    !modelId || isPersonal(modelId) || session.contextRefType==='practice' || session.contextRefType==='diagnostic')
    throw new ForbiddenException('请从当前即时助教选择可用的普通模型，不在评测或个人连接中附带历史问答。');
  assertCourseAssessmentAvailable(store,session.studentId,session.userRole);
  const row=store.find('assistantMessages',{sessionId:session.id,id:feedback.messageId,sender:'assistant'});
  if (!row || hiddenReply(row) || !row.modelId || !row.source || row.source==='rules') throw new NotFoundException('当前会话中找不到可使用的原回答。');
  if (isPersonal(row.modelId) || (row.modelId.startsWith('api-') || modelId.startsWith('api-')) && row.modelId!==modelId)
    throw new ForbiddenException('请使用原回答所属的模型连接。');
  const fingerprint=assistantDigest([row.id,row.sessionId,row.content,row.modelId,row.source]);
  return {messageId:row.id,action:feedback.action,content:row.content,fingerprint};
}

export function freezeAssistantFeedback(store:InMemoryStoreService,turn:AssistantTurnRecord,reply:RenderedAssistantReply,messageId:string) {
  if (!turn.feedback) return;
  const message=store.find('assistantMessages',{id:messageId,sessionId:turn.sessionId,sender:'assistant'});
  if (!message) throw new ConflictException('找不到新回答。');
  message.feedback=structuredClone(turn.feedback);
  if (turn.feedback.action!=='practice') return;
  const items=assistantQuestions.parse(reply.quickQuestions);
  message.quickQuestions=items.map(({prompt,options},index)=>({id:'quick:'+messageId+':'+index,prompt,options:[...options]}));
  turn.quick={items,requests:[]};
}

export function assistantQuickAction(turn:AssistantTurnRecord,message:AssistantMessage,command:z.infer<typeof quickSchema>):AssistantHistoryMessage {
  if (hiddenReply(message)||turn.status!=='completed'||turn.feedback?.action!=='practice'||!turn.quick||!message.quickQuestions)
    throw new NotFoundException('原回答已不可用或没有随答练习。');
  const {requestKey,...fields}=command, hash=assistantDigest(fields);
  const previous=turn.quick.requests.find(entry=>entry.key===requestKey);
  const result=()=>{const {requestKey:_key,...view}=displayReply(message);return structuredClone(view);};
  if (previous) {
    if (previous.hash!==hash) throw new ConflictException('该请求已用于其他练习操作。');
    return result();
  }
  const index=message.quickQuestions.findIndex(item=>item.id===command.questionId);
  const item=message.quickQuestions[index], key=turn.quick.items[index];
  if (!item || !key || item.id!=='quick:'+message.id+':'+index ||
    assistantDigest([item.prompt,item.options])!==assistantDigest([key.prompt,key.options]))
    throw new ConflictException('题目与原回答不一致，请重新读取。');
  if (item.answer) {
    if (command.action!=='answer' || command.selectedIndex!==item.answer.selectedIndex) throw new ConflictException('已保存本题首次作答，请重新读取。');
    return result();
  }
  if (command.action==='hint') {
    if (item.hint) return result();
    item.hint=key.hint;
  } else {
    const selectedIndex=command.selectedIndex;
    item.answer={selectedIndex,correctIndex:key.correctIndex,correct:selectedIndex===key.correctIndex,explanation:key.explanation,
      optionFeedback:key.optionFeedback[selectedIndex],hintUsed:Boolean(item.hint),at:new Date().toISOString()};
  }
  turn.quick.requests.push({key:requestKey,hash});
  return result();
}
