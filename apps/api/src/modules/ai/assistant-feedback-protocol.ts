import { z } from 'zod';
const text = (max:number) => z.string().min(1).max(max).trim().min(1);
const normalized = (text:string) => text.normalize('NFKC').replace(/\s/gu,'').toLowerCase();
const item=z.object({prompt:text(320),options:z.array(text(150)).length(3),hint:text(240),correctIndex:z.number().int().min(0).max(2),
  explanation:text(400),optionFeedback:z.array(text(240)).length(3)}).strict()
  .refine(value=>new Set(value.options.map(normalized)).size===3 && new Set(value.optionFeedback.map(normalized)).size===3,
    '选项与每项反馈应互不重复。');
export const assistantQuestions = z.array(item).length(2).refine(value=>value.length===2 && normalized(value[0].prompt)!==normalized(value[1].prompt),
  '两道题需使用不同情境。');
export type AssistantGeneratedQuestion = z.infer<typeof item>;

const string={type:'string'};
const three={type:'array',items:string,minItems:3,maxItems:3};
const fields={prompt:string,options:three,hint:string,correctIndex:{type:'integer',minimum:0,maximum:2},explanation:string,optionFeedback:three};
const object=(properties:object)=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
export const assistantPracticeSchema = object({reply:string,evidenceIds:{type:'array',items:string},sourceKeys:{type:'array',items:string},
  quickQuestions:{type:'array',items:object(fields),minItems:2,maxItems:2}});
export function parseAssistantPractice(value:unknown) {
  return z.object({reply:text(4000),evidenceIds:z.array(text(180)).max(50),sourceKeys:z.array(text(100)).max(50).optional(),
    quickQuestions:assistantQuestions}).strict().parse(value);
}
