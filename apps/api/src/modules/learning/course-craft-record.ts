import type { CourseCraftView, CourseCraftQuestion, CourseCraftSource, CourseCraftAnswer, StudioSubject } from '@study-agent/contracts';
import type { TopicWhiteboardAuthorization } from './topic-whiteboard-record';
export type CourseCraftRecord = {
  id:string; ownerUserId:string; studentId:string|null; subject:StudioSubject|null;
  prompt:string; modelId:string; modelName:string; requestKey:string; requestHash:string;
  /** Captured on the server. Omitted from courseCraftPublic and the model context. */
  projectVersion?: string;
  desktopModelId?: string;
  projectTask?: { id: string; generation: number };
  sourceMode?: CourseCraftView['sourceMode'];
  authorization:TopicWhiteboardAuthorization; revision:number; taskId:string;
  status:CourseCraftView['status']; title:string|null; overview:string|null;
  sources:CourseCraftSource[]; questions:CourseCraftQuestion[]; answers:CourseCraftAnswer['answers']|null;
  scale:CourseCraftAnswer['scale']|null; courseId:string|null; createdAt:string; updatedAt:string;
  commands:Array<{key:string;hash:string;kind:string}>;
};
export const craftTaskKind='learning.course-craft.prepare';
export function courseCraftPublic(row:CourseCraftRecord):CourseCraftView {
  const {id,prompt,modelId,modelName,studentId,subject,revision,status,title,overview,sources,questions,answers,scale,courseId,createdAt,updatedAt}=row;
  const mode = row.sourceMode ? { sourceMode: row.sourceMode } : {};
  return structuredClone({id,prompt,modelId,modelName,studentId,subject,revision,status,title,overview,sources,questions,answers,scale,courseId,error:null,createdAt,updatedAt,...mode});
}

export const craftSourceTitle = (source: CourseCraftSource) =>
  source.kind === 'user_topic' ? source.title : source.title + '（检索摘要）';
