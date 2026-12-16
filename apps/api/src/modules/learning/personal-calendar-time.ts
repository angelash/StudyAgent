import type { PersonalCalendarEvent, PersonalCalendarMoveInput, PersonalCalendarMovePreview } from '@study-agent/contracts';
import { calendarIntervalsOverlap, calendarLoadByLocalDate, calendarLocalMinute, localMinuteChoices } from './guidance-calendar-time';
import type { PersonalCalendarRecord } from './personal-calendar-record';
import { sourceDigest } from './source-course-content';

export function sessionConflict(event:PersonalCalendarEvent,others:PersonalCalendarEvent[]) {
  return others.some(row=>row.courseKind===event.courseKind && row.courseId===event.courseId &&
    row.lessonId===event.lessonId && row.status==='scheduled');
}

export function previewPersonalMove(plan:PersonalCalendarRecord,event:PersonalCalendarEvent,input:PersonalCalendarMoveInput,
  busy:PersonalCalendarEvent[],now:number):PersonalCalendarMovePreview {
  const {localDate,localTime}=input, {timeZone}=event;
  const warnings:string[]=[];
  const choices=localMinuteChoices({localDate,localTime},timeZone);
  const choice=choices.length===1 ? choices[0] : undefined;
  const startsAt=choice?.instant??null;
  const endsAt=startsAt ? new Date(Date.parse(startsAt)+Date.parse(event.endsAt)-Date.parse(event.startsAt)).toISOString() : null;
  if (!choice) warnings.push('这个当地时刻不存在或有两种时差，请另选时间。');
  if (localDate<plan.input.startDate || localDate>plan.input.targetDate) warnings.push('请输入原计划开始日期至目标日期内的日期。');
  if (!plan.input.weekdays.includes(new Date(localDate).getUTCDay() || 7)) warnings.push('请选择原计划允许的学习日。');
  if (startsAt && endsAt) {
    if (Date.parse(startsAt)<=now) warnings.push('请选择尚未开始的时间。');
    if (startsAt===event.startsAt) warnings.push('请选择与原安排不同的时间。');
    if (calendarLocalMinute(Date.parse(endsAt)-1,timeZone).localDate!==localDate) warnings.push('请在同一天内完成本节。');
    if (busy.some(row=>calendarIntervalsOverlap(row,{startsAt,endsAt}))) warnings.push('该时段已有课程，请换个时间。');
    const index=plan.events.findIndex(row=>row.id===event.id);
    if (plan.events.some((row,i)=>i<index && row.endsAt>startsAt || i>index && row.startsAt<endsAt))
      warnings.push('请保留原计划的课节顺序，勿跨越前一节或后一节。');
    const loads=calendarLoadByLocalDate([...busy,{startsAt,endsAt}],timeZone);
    if (loads.some(day=>day.localDate===localDate && day.occupiedMinutes>plan.input.dailyBudgetMinutes))
      warnings.push('调整后将超过当天学习预算，请另选日期。');
  }
  const context=busy.map(row=>[row.id,row.startsAt,row.endsAt,row.revision]).sort(([a],[b])=>String(a).localeCompare(String(b)));
  return {...input,startsAt,endsAt,warnings,canConfirm:!warnings.length,
    fingerprint:sourceDigest([plan.courseFingerprint,plan.id,plan.revision,input,startsAt,endsAt,context])};
}
