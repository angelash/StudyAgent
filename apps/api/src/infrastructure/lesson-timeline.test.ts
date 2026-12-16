import {expect,it} from 'vitest';
import type {ClassroomSessionView} from '@study-agent/contracts';
import {lessonTimeline} from '../../../web/app/studio/classroom/lesson-timeline';

function fixture() {
  const step = {id:'s1',title:'原题',narration:'第一句。第二句。'};
  const anchor = {stepId:'s1',cursor:0,unitId:'first',sentenceText:'第一句。',sentenceCursor:0,
    contentFingerprint:'v1',presentationVersion:'speech-v2'};
  const answer = {id:'answer',role:'assistant',content:'回答',anchor};
  const session = {lesson:{steps:[step,{id:'s2',title:'迁移',narration:'下一步。'}]},contentFingerprint:'v1',
    cursor:1,revealed:2,sentenceCursor:0,messages:[{...answer,id:'prompt',role:'user',content:'提问'},answer],
    presentation:{version:'speech-v2',tracks:{s1:{units:[{text:'第一句。',id:'first'},{text:'第二句。',id:'second'}]},
      s2:{units:[{text:'下一步。',id:'third'},{text:'不可见',id:'unseen'}]}}}};
  return session as unknown as ClassroomSessionView;
}
const events = (s:ClassroomSessionView)=>lessonTimeline(s).moments.map(event=>
  event.kind==='message'?event.message.id:event.frame.unitId);

it('places both sides of a conversation immediately after the spoken line without reading ahead',()=>{
  const session = fixture(), copy=structuredClone(session);
  expect(events(session)).toEqual(['first','prompt','answer','second','third']);
  expect(session).toEqual(copy);
});
it('does not invent positions for legacy or unrelated presentation versions',()=>{
  const session=fixture();
  delete session.messages[0].anchor;
  session.messages[1].anchor!.contentFingerprint='other';
  expect(events(session)).toEqual(['first','second','third','prompt','answer']);
});
it('binds the question to the atomic reply without needing a duplicate anchor',()=>{
  const session=fixture();
  delete session.messages[0].anchor;
  for (const m of session.messages) m.at='2026-12-16T04:22:54.123Z';
  expect(events(session)).toEqual(['first','prompt','answer','second','third']);
});
it('plays a revisited line before a later question without replaying previous messages',()=>{
  const session=fixture();
  const first=session.messages[0];
  session.messages.push({...first,id:'q2',anchor:{...first.anchor!,unitId:'second',sentenceText:'第二句。',sentenceCursor:1}},
    {...first,id:'q3'});
  expect(events(session)).toEqual(['first','prompt','answer','second','q2','first','q3','third']);
});
