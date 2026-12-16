import { describe,expect,it } from 'vitest';
import { intentKey,planNote,restoreSelection } from '../../../web/lib/course-intent';

describe('scoped material handoff',()=>{
  it('keeps owner, learner and subject separate and treats adult scope as independent of prior subject',()=>{
    expect(intentKey('adult','','math')).toBe(intentKey('adult','','english'));
    expect(new Set([intentKey('a','','math'),intentKey('b','','math'),intentKey('a','s','math'),
      intentKey('a','s','english'),intentKey('a','s2','math')]).size).toBe(5);
  });
  it('restores only page selections with an exact current version and no missing pages',()=>{
    const files = ['current','changed','missing'].map(id=>({material:{id,pages:[{page:1},{page:2}]},version:'v2'}));
    const selected = {current:{version:'v2',pages:[1,2,2]}, changed:{version:'v1',pages:[1]},
      missing:{version:'v2',pages:[1,3]}, removed:{version:'v2',pages:[1]}};
    expect(restoreSelection(selected,files)).toEqual({current:{version:'v2',pages:[1,2]}});
  });
  it('limits the shared note to the visible choices and selected roles',()=>{
    expect(planNote('自主学习',{},['a'])).toBe('');
    expect(planNote('考前冲刺',{a:'作业与习题',x:'教学大纲',b:'hidden'},['b','a']))
      .toBe('先辨认考试范围与薄弱点，再用变式检查。 第2份为作业与习题');
  });
});
