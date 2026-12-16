import type { CourseCalendarInput, CourseCalendarLesson } from './course-calendar';
import type { StudioScheduleEvent } from './studio';

type PersonalCalendarCourseRef = {
  courseKind:'source'|'classroom';
  courseId:string;
  courseTitle:string;
};

export type PersonalCalendarCourse = PersonalCalendarCourseRef & {
  lessons:CourseCalendarLesson[];
  load?:{practiceQuestions:number;projects:number;checkQuestions:number};
};
export type PersonalCalendarPlan = PersonalCalendarCourseRef & {
  id:string;
  input:CourseCalendarInput;
  createdAt:string;
  revision:number;
};

export type PersonalCalendarEvent = Omit<StudioScheduleEvent,'studentId'|'subject'> & PersonalCalendarCourseRef & {
  studentId:null;
  subject:null;
  planId:string;
  planSessionId:string;
  lessonId:string;
  href:string|null;
  status:'scheduled'|'completed'|'skipped';
  revision:number;
  localDate:string;
  localTime:string;
  timeZone:string;
};

export type PersonalCalendarView = {
  courses:PersonalCalendarCourse[];
  plans:PersonalCalendarPlan[];
  events:PersonalCalendarEvent[];
};

export type PersonalCalendarConfirm = { input:CourseCalendarInput; fingerprint:string; requestKey:string };
export type PersonalCalendarMoveInput = { eventId:string; expectedRevision:number; localDate:string; localTime:string };
export type PersonalCalendarMovePreview = PersonalCalendarMoveInput & {
  startsAt:string|null;
  endsAt:string|null;
  warnings:string[];
  canConfirm:boolean;
  fingerprint:string;
};
export type PersonalCalendarMove = PersonalCalendarMoveInput & { fingerprint:string; requestKey:string };
export type PersonalCalendarStatus = {
  eventId:string;
  expectedRevision:number;
  status:PersonalCalendarEvent['status'];
  requestKey:string;
};
