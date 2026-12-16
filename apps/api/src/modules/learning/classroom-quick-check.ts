import { ConflictException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ClassroomQuickCheck, ClassroomQuickItem } from '@study-agent/contracts';
import type { ClassroomSessionRecord } from './classroom.service';
import type { GeneratedQuickCheck } from '../ai/classroom-feedback';
import { validate } from '../../common/validation';

const digest = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const itemHash = (item:ClassroomQuickItem) => digest([item.id,item.prompt,item.options]);
export type QuickKey = { hash:string; transfer?:ClassroomQuickItem };

/** Transfer prompts stay with the existing private answer keys until the first submitted mistake. */
export function freezeQuickCheck(session:ClassroomSessionRecord,messageId:string,check:GeneratedQuickCheck):ClassroomQuickCheck {
  function save(id:string, value:GeneratedQuickCheck['transfer'], transfer?:ClassroomQuickItem) {
    const item = {id,prompt:value.prompt,options:[...value.options]};
    session.answerKeys[id] = {answer:value.correctIndex,explanation:value.explanation,
      ...(value.optionFeedback ? {optionExplanations:[...value.optionFeedback]} : {}),
      quick:{hash:itemHash(item),...(transfer ? {transfer} : {})}};
    return item;
  }
  const id='quick:'+messageId;
  return save(id,check,save(id+':transfer',check.transfer));
}

const id = z.string().min(1).max(200);
const schema = z.object({messageId:id, questionId:id, selectedIndex:z.number().int().min(0).max(2), requestKey:z.string().min(8).max(180)}).strict();

export function submitQuickCheck(row:ClassroomSessionRecord,input:unknown) {
  const {messageId,questionId,selectedIndex,requestKey}=validate(schema,input);
  const hash=digest([messageId,questionId,selectedIndex]);
  const previous=row.requests.find(request=>request.key===requestKey);
  if (previous) {
    if (previous.kind!=='quick-check'||previous.hash!==hash) throw new ConflictException('请求标识已用于其他课堂操作。');
    return;
  }
  const check=row.messages.find(message=>message.id===messageId && message.role==='assistant')?.quickCheck;
  const item=check?.id===questionId ? check : check?.answer?.transfer;
  if (!item || item.id!==questionId) throw new NotFoundException('请先打开这条回复中的理解检查。');
  const key=row.answerKeys[item.id];
  if (!key?.quick || key.quick.hash!==itemHash(item) || typeof key.answer!=='number' || !item.options[selectedIndex] || !item.options[key.answer])
    throw new ConflictException('理解题与已保存的讲解无法核对，请重新读取课堂。');
  if (item.answer) {
    if (item.answer.selectedIndex!==selectedIndex) throw new ConflictException('这道理解题已提交，请查看首次回答。');
    return;
  }
  const now=new Date().toISOString(),correct=selectedIndex===key.answer;
  item.answer={selectedIndex,correctIndex:key.answer,correct,explanation:key.explanation,at:now,
    ...(key.optionExplanations?.[selectedIndex] ? {optionFeedback:key.optionExplanations[selectedIndex]} : {}),
    ...(!correct && item===check && key.quick.transfer ? {transfer:structuredClone(key.quick.transfer)} : {})};
  row.requests.push({key:requestKey,hash,kind:'quick-check',messageId,questionId});
  row.updatedAt=now;
  row.revision++;
}
