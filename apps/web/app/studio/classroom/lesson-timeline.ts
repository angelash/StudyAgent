import { classroomStepUnits, type ClassroomChatMessage, type ClassroomSessionView, type ClassroomStep } from '@study-agent/contracts';

export type Frame = { index:number; step:ClassroomStep; sentence:number; text:string; unitId:string };
type Line = { kind:'line'; frame:Frame; revisit?:boolean };
type Reply = { kind:'message'; message:ClassroomChatMessage; frame?:Frame };
export type Moment = Line | Reply;
export type Turn = { kind:'lines'; frames:Frame[]; revisit?:boolean } | Reply;

/** The transcript is a projection. Never persist playback, turn a seek into a new visit, or
 * use a response timestamp to infer the location of a legacy conversation. */
export function lessonTimeline(session:ClassroomSessionView) {
  const moments:Moment[] = [], turns:Turn[] = [];
  const reveal = session.lesson.steps.slice(0,session.revealed);
  const frames = reveal.map((step,index)=>classroomStepUnits(session,step).map((unit,sentence)=>({
    index,step,sentence,text:unit.text,unitId:unit.id
  })));
  const visible = frames.map((units,index)=>index===session.cursor ? Math.min(units.length,(session.sentenceCursor??0)+1):units.length);
  const anchors = session.messages.map((message,i)=>{
    // A completed turn appends both messages atomically with the same timestamp.
    // The saved anchor lives on the response. Never pair by text or across turns.
    const next = session.messages[i+1];
    const pair = message.role==='user' && next?.role==='assistant' && message.at && message.at===next.at;
    const anchor = message.anchor ?? (pair ? next.anchor : undefined);
    if (!anchor || anchor.contentFingerprint!==session.contentFingerprint ||
        anchor.presentationVersion!==(session.presentation?.version??'legacy-v1')) return;
    const frame = frames[anchor.cursor]?.[anchor.sentenceCursor];
    if (!frame || frame.step.id!==anchor.stepId || frame.unitId!==anchor.unitId || frame.text!==anchor.sentenceText) return;
    visible[anchor.cursor] = Math.max(visible[anchor.cursor],anchor.sentenceCursor+1);
    return frame;
  });
  const lines = frames.flatMap((group,index)=>group.slice(0,visible[index]));
  const positions = new Map(lines.map((line,i)=>[line,i]));
  let next = 0, previous: Frame|undefined;
  function append(frame:Frame,revisit=false) {
    moments.push({kind:'line',frame,revisit});
    const last = turns.at(-1);
    if (last?.kind==='lines' && !last.revisit && !revisit && last.frames[0].index===frame.index) last.frames.push(frame);
    else turns.push({kind:'lines',frames:[frame],revisit});
    previous = frame;
  }
  // Older conversations have no sentence anchor. Show them in their saved order, marked as such.
  const original:Reply[] = [];
  session.messages.forEach((message,i)=>{
    const frame = anchors[i], at = frame && positions.get(frame);
    const reply:Reply = {kind:'message',message,frame};
    if (!frame || at==null) { original.push(reply);return; }
    if (at < next && previous!==frame) append(frame,true);
    while (next<=at) append(lines[next++]);
    if (original.length) {
      moments.push(...original);turns.push(...original);original.length=0;
    }
    moments.push(reply); turns.push(reply);
  });
  while (next<lines.length) append(lines[next++]);
  moments.push(...original);turns.push(...original);
  return {moments,turns};
}

export function stepLabel(step:ClassroomStep) {
  const phases = {orient:'导入',concept:'概念',example:'例题',contrast:'辨析',check:'检查',transfer:'迁移'};
  return phases[step.phase as keyof typeof phases]??'讲解';
}
