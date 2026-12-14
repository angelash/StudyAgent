import { describe, expect, it } from 'vitest';
import { objectiveEstimate, type CourseSourceSnapshot } from '@study-agent/contracts';
import { roundingContent, roundingTemplate } from './rounding-template';
import { checkGeneratedCourse } from './source-course-content';

describe('grade four mathematics • rounding to ten thousand', () => {
  const sources = roundingTemplate.sections.map((text,i): CourseSourceSnapshot => ({
    key: 's'+i, title: roundingTemplate.material, materialId:'card', kind:'text', page:i+1, text, blocks:[],
    version:'1', sha256:'synthetic', fingerprint:'test', structureReviewRequired:false,
  }));
  const content = roundingContent(sources.map(s=>s.key));
  const lesson = content.lessons[0];
  it('checks the two original citations and each keyed answer independently',()=>{
    expect(checkGeneratedCourse(content,sources)).toEqual(content);
    expect(()=>checkGeneratedCourse(content,sources.slice(0,1))).toThrow('引用');
    const questions = lesson.questions;
    expect(new Set(questions.map(q=>q.prompt)).size).toBe(3);
    expect(questions.map(q=>q.options[q.answer])).toEqual([
      Math.floor(372816 / 1000)%10 + '（千位）',
      '不对，原数的千位是4，应约为' + Math.round(584999 / 10000) + '万',
      '约' + Math.round(995000 / 10000) + '万册',
    ]);
    for (const q of questions) {
      expect(new Set(q.options).size).toBe(4);
      expect(new Set(q.hints).size).toBe(2);
    }
    expect([644999,645000,649999].map(n=>Math.round(n/10000))).toEqual([64,65,65]);
  });
  it('keeps older two-item feedback below the evidence threshold and allows an estimate only with sufficient first responses',()=>{
    const grade = (correct:number, independentCorrect:number, skipped:number, total=lesson.questions.length) =>
      objectiveEstimate('pilot',lesson.objective,{
        total, remaining:0, answered:total, correct, independentCorrect, assisted:correct-independentCorrect, skipped, dontKnow:0,
        incorrect:total-correct-skipped, complete:true, nextQuestionIndex:-1, reviewQuestionIds:[],
      });
    expect(grade(2,2,0,2).status).toBe('insufficient');
    expect(grade(3,3,0)).toMatchObject({status:'likely_met',ratio:1,tier:'estimate'});
    expect(grade(3,2,0)).toMatchObject({status:'likely_met',ratio:0.83});
    expect(grade(2,2,1)).toMatchObject({status:'needs_practice',ratio:0.67});
  });
});
