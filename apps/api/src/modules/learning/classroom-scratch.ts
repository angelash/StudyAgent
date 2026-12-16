import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { reviewScratch, type ClassroomScratchHistory, type ClassroomScratchVersion } from '@study-agent/contracts';
import { z } from 'zod';
import { validate } from '../../common/validation';
import type { ClassroomSessionRecord } from './classroom.service';

const questionId=z.string().min(1).max(200);
const point=z.object({x:z.number().min(0).max(1),y:z.number().min(0).max(1)}).strict();
const strokes=z.array(z.object({points:z.array(point).min(1).max(1024)}).strict()).max(64)
  .refine(list=>list.reduce((total,stroke)=>total+stroke.points.length,0)<=1024,'一份演算稿最多保存 1024 个笔迹点。');
const text=z.string().max(1200);
const readSchema=z.object({questionId}).strict();
const saveSchema=z.object({questionId,requestKey:z.string().min(8).max(180),previousCount:z.number().int().min(0).max(12),
  strokes,recognitionText:text,correctedText:text,review:z.boolean()}).strict();

function submitted(row:ClassroomSessionRecord,id:string) {
  const receipt=row.answers.find(item=>item.questionId===id);
  return Boolean(receipt && !receipt.skipped && (!receipt.disposition || receipt.disposition==='answered'));
}

function history(row:ClassroomSessionRecord,id:string):ClassroomScratchHistory {
  if (!row.lesson.questions.some(question=>question.id===id)) throw new NotFoundException('本课堂中没有这道题。');
  const versions=row.scratchVersions?.find(item=>item.questionId===id)?.versions??[];
  return {questionId:id,canReview:submitted(row,id),versions:structuredClone(versions)};
}

export function scratchHistory(row:ClassroomSessionRecord,input:unknown) {
  return history(row,validate(readSchema,input).questionId);
}

/** Append to an owner-only question history. It never replaces a submitted answer or moves the player. */
export function saveScratchVersion(row:ClassroomSessionRecord,input:unknown) {
  const command=validate(saveSchema,input);
  const {questionId:id,requestKey,previousCount,review,...draft}=command;
  const previous=history(row,id),prior=row.requests.find(entry=>entry.key===requestKey);
  const hash=createHash('sha256').update(JSON.stringify(command)).digest('hex');
  if (prior) {
    if (prior.kind!=='scratch' || prior.hash!==hash) throw new ConflictException('请求标识已用于其他课堂操作。');
    return previous;
  }
  if (previousCount!==previous.versions.length) throw new ConflictException('演算稿已经更新，请读取最新版本并核对。');
  if (previousCount>=12) throw new ConflictException('本题已有 12 份演算稿，请保留本地草稿。');
  if (!draft.strokes.length && !draft.correctedText.trim()) throw new BadRequestException('请先写下演算步骤。');
  if (review && !previous.canReview) throw new ConflictException('先独立提交本题作答，再核对演算步骤。');
  if (review && !draft.correctedText.trim()) throw new BadRequestException('请先校对演算文字。');
  const version:ClassroomScratchVersion={
    ...draft,id:'scratch:'+randomUUID(),at:new Date().toISOString(),beforeAnswer:!row.answers.some(item=>item.questionId===id),
    ...(review ? {review:reviewScratch(draft.correctedText)} : {})
  };
  const current=row.scratchVersions?.find(item=>item.questionId===id);
  if (current) current.versions.push(version);
  else (row.scratchVersions??=[]).push({questionId:id,versions:[version]});
  row.requests.push({key:requestKey,kind:'scratch',questionId:id,hash});
  return history(row,id);
}

/** A turn may quote the explicitly selected transcription, never a drawing or automatic recognition. */
export function scratchReference(row:ClassroomSessionRecord,command:{questionId?:string;scratchVersionId?:string;message:string}) {
  if (!command.scratchVersionId) return {};
  const id=command.questionId;
  if (!id || !submitted(row,id)) throw new BadRequestException('先独立提交本题作答，再向老师发送校对后的演算稿。');
  const versions=row.scratchVersions?.find(item=>item.questionId===id)?.versions??[];
  const index=versions.findIndex(item=>item.id===command.scratchVersionId);
  const corrected=versions[index]?.correctedText.trim();
  if (!corrected || !command.message.includes(corrected)) throw new BadRequestException('找不到本题的原演算稿或发送文字与校对稿不符。');
  return {scratchVersionId:command.scratchVersionId,scratchVersionNumber:index+1};
}
