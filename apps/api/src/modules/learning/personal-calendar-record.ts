import type { PersonalCalendarEvent, PersonalCalendarPlan } from '@study-agent/contracts';

export type PersonalCalendarRecord = PersonalCalendarPlan & {
  ownerUserId:string;
  courseFingerprint:string;
  events:PersonalCalendarEvent[];
  commands:Array<{
    key:string;
    hash:string;
    result:PersonalCalendarPlan | PersonalCalendarEvent;
  }>;
};

export function planView(row:PersonalCalendarRecord):PersonalCalendarPlan {
  const {id,courseId,courseKind,courseTitle,input,createdAt,revision}=row;
  return {id,courseId,courseKind,courseTitle,input:structuredClone(input),createdAt,revision};
}
