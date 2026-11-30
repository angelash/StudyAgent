import type { SourceCourseCheckContent } from '@study-agent/contracts';
import type { PreparedSourceCheck } from './source-course-check-content';
import type { InMemoryUserAccount } from '../../infrastructure/in-memory-store.service';

export type SourceCheckAuthorization={role:InMemoryUserAccount['role'];sessionTokenHash:string;bindingId?:string;bindingHash?:string;
  guardianId?:string;accessId?:string;accessVersion?:number};

export type SourceCourseCheckRecord={id:string;ownerUserId:string;studentId:string|null;courseId:string;courseFingerprint:string;
  requestKey:string;requestHash:string;prepared:PreparedSourceCheck;revision:number;taskId:string;
  authorization?:SourceCheckAuthorization;
  /** 232 §6: a pre-course short test on the estimate tier. Absent means the course's independent check. */
  purpose?:'baseline';generationStage?:'writing'|'reviewing'|'completed';modelName?:string;contentFingerprint?:string|null;draftFingerprint?:string;
  contentVersion?:number;contentUpdatedAt?:string;contentActorId?:string|null;
  contentHistory?:Array<{contentVersion:number;contentFingerprint:string;content:SourceCourseCheckContent;at:string|null;actorId:string|null;modelId?:string}>;
  authoringExposures?:Array<{actorId:string;contentFingerprint:string;at:string}>;
  status:'queued'|'generating'|'ready'|'failed'|'cancel_requested'|'cancelled'|'published'|'superseded'|'withdrawn';
  content:SourceCourseCheckContent|null;originalContent:SourceCourseCheckContent|null;
  modelReview:{decision:'pass'|'revised'|'uncertain';inputFingerprint:string;outputFingerprint:string;modelId:string;at:string;issues:string[]}|null;
  createdAt:string;updatedAt:string;publishedAt:string|null;withdrawnAt:string|null;
  commands:Array<{key:string;kind:string;hash:string;effectiveRevision:number;at:string;actorUserId?:string;contentFingerprint?:string;contentVersion?:number;publicationRevision?:number}>};
export type SourceCourseCheckPublication={id:string;courseId:string;ownerUserId:string;studentId:string|null;checkId:string|null;definitionFingerprint:string|null;revision:number;updatedAt:string;
  /** The pre-course short test is published through the same row; absent on rows written before it existed. */
  baselineCheckId?:string|null;baselineDefinitionFingerprint?:string|null;baselineRevision?:number};
export type SourceCheckSlot={checkId:string|null;definitionFingerprint:string|null;revision:number};

/** The publication fields of one purpose: the course's independent check or its pre-course short test. */
export function sourceCheckSlot(pointer:SourceCourseCheckPublication|undefined,purpose:SourceCourseCheckRecord['purpose']):SourceCheckSlot|null{
  if(!pointer)return null;
  if(purpose==='baseline')return{checkId:pointer.baselineCheckId??null,definitionFingerprint:pointer.baselineDefinitionFingerprint??null,revision:pointer.baselineRevision??0};
  return{checkId:pointer.checkId,definitionFingerprint:pointer.definitionFingerprint,revision:pointer.revision};
}
export function setSourceCheckSlot(pointer:SourceCourseCheckPublication,purpose:SourceCourseCheckRecord['purpose'],slot:SourceCheckSlot){
  if(purpose==='baseline'){pointer.baselineCheckId=slot.checkId;pointer.baselineDefinitionFingerprint=slot.definitionFingerprint;pointer.baselineRevision=slot.revision;}
  else{pointer.checkId=slot.checkId;pointer.definitionFingerprint=slot.definitionFingerprint;pointer.revision=slot.revision;}
}
