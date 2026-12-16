import { z } from 'zod';
import { classroomReplyPresentationSchema, parseClassroomReplyBoard } from './classroom-reply-board';

const normalized = (text:string) => text.normalize('NFKC').replace(/\s/gu,'').toLowerCase();
const text = (max:number) => z.string().trim().min(1).max(max);
const item = z.object({
  prompt:text(320), options:z.array(text(150)).length(3),
  correctIndex:z.number().int().min(0).max(2), explanation:text(400),
  optionFeedback:z.array(text(240)).length(3).optional()
}).strict();
const validOptions = (value:z.infer<typeof item>)=>new Set(value.options.map(normalized)).size===3;
export const quickCheckSchema = item.extend({transfer:item}).refine(value=>
  validOptions(value) && validOptions(value.transfer) && normalized(value.prompt)!==normalized(value.transfer.prompt),
  '理解题与迁移题需不同情境，每题三个选项互不重复');
export type GeneratedQuickCheck = z.infer<typeof quickCheckSchema>;

const string = {type:'string'};
const fields = {prompt:string,options:{type:'array',items:string},correctIndex:{type:'integer',minimum:0,maximum:2},explanation:string,
  optionFeedback:{type:'array',items:string,minItems:3,maxItems:3}};
const object = (properties:object) => ({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
export const classroomFeedbackSchema = object({...classroomReplyPresentationSchema.properties,
  quickCheck:{anyOf:[{type:'null'},object({...fields,transfer:object(fields)})]}});

export function parseClassroomFeedback(raw:unknown) {
  const {quickCheck,...presentation}=z.object({quickCheck:quickCheckSchema.nullish()}).passthrough().parse(raw);
  return {...parseClassroomReplyBoard(presentation),...(quickCheck ? {quickCheck} : {})};
}
