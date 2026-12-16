import { z } from 'zod';
import type { DesktopProjectView } from './project-receipt';
const id = z.string().min(1).max(180), key = z.string().min(8).max(180);
export const courseCraftStartSchema = z.object({ prompt: z.string().trim().min(2).max(2000), modelId: id,
  desktopModelId: z.string().regex(/^(?!auto$|api-|personal-|teaching-)[a-z0-9][a-z0-9._:-]{0,179}$/i).optional(),
  sourceMode: z.enum(['search', 'topic']).optional(),
  scale: z.literal('single').optional(),
  studentId: id.optional(), subject: z.enum(['math','chinese','english','chemistry']).optional(), requestKey: key,
}).strict().refine(v => Boolean(v.studentId) === Boolean(v.subject), '档案和学科需要同时选择')
  .refine(v => v.sourceMode === undefined || v.modelId === 'teaching-portal-project', '仅教学项目可以明确选择主题或公开检索')
  .refine(v => v.desktopModelId === undefined || v.modelId === 'teaching-portal-project', '请先选用小九教学连接');
export const courseCraftQuestionSchema = z.object({ id: id, title: z.string().trim().min(1).max(250),
  kind: z.enum(['multiple','single','text']), options: z.array(z.object({ id: id, label: z.string().trim().min(1).max(180) }).strict()).max(10),
}).strict();
export const courseCraftQuestionsSchema = z.object({ title: z.string().trim().min(1).max(180),
  overview: z.string().trim().min(1).max(700), questions: z.array(courseCraftQuestionSchema).min(1).max(3) }).strict();
export const courseCraftAnswerSchema = z.object({ expectedRevision: z.number().int().nonnegative(), requestKey: key,
  answers: z.array(z.object({ questionId: id, selected: z.array(id).max(10), text: z.string().trim().max(1000), skipped: z.boolean() }).strict()).max(3),
  scale: z.enum(['single','brief','standard','deep']),
}).strict();
export const courseCraftControlSchema = z.object({ expectedRevision: z.number().int().nonnegative(), requestKey: key }).strict();
export type CourseCraftQuestion = z.infer<typeof courseCraftQuestionSchema>;
export type CourseCraftAnswer = z.infer<typeof courseCraftAnswerSchema>;
export type CourseCraftSource =
  | { title: string; url: string; content: string; kind: 'search_excerpt'; retrievedAt: string }
  | { title: string; url: null; content: string; kind: 'user_topic'; retrievedAt: null };
export type CourseCraftLearnerResults = { measuredAt:string; secure:string[]; fragile:string[]; learning:string[]; notice:string;
  insufficientCount?: number; omittedCount?: number };
export type CourseCraftBlueprint = {
  fingerprint: string; title: string; overview: string; scopeNote: string;
  units?: Array<{ title: string; objective: string; lessonIndices: number[] }>;
  lessons: Array<{ title: string; objective: string; fingerprint?: string }>;
};
export type CourseCraftView = DesktopProjectView & { id: string; prompt: string; modelId: string; modelName: string; studentId: string | null;
  sourceMode?: 'search' | 'topic';
  subject: string | null; revision: number; status: 'queued'|'researching'|'questioning'|'awaiting_answers'|'awaiting_blueprint'|'lesson_ready'|'building'|'completed'|'failed'|'cancelled';
  title: string | null; overview: string | null; sources: CourseCraftSource[]; questions: CourseCraftQuestion[];
  answers: CourseCraftAnswer['answers'] | null; scale: CourseCraftAnswer['scale'] | null;
  blueprint?: CourseCraftBlueprint & {
    previous?: CourseCraftBlueprint & { action: 'edit' | 'deepen' | 'split' | 'revise'; lessonIndex?: number };
    remainingAdjustments?: number; maxLessons?: number;
    /** Formal results the blueprint was planned from: atom names by status only. Absent when nothing was measured. */
    learnerResults?: CourseCraftLearnerResults; needsReplan?: boolean };
  preview?: { planned:number; reviewed:number; fingerprint:string; blocked?:boolean;
    lesson?:{id:string;title:string;objective:string;introduction:string;summary:string};
    sessionId?:string; lessonId?:string; lessonIndex?:number; lessonTitle?:string };
  courseId: string | null; error: string | null; errorCode?: string; createdAt: string; updatedAt: string };
