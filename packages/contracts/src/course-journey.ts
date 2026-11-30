import type { ClassroomPracticeSummary } from './classroom';
import type { ObjectiveEstimate } from './objective-estimate';
export type CourseLessonActivity={lessonId:string;kind:'lecture'|'unit_check';
  reading:{state:'not_started'|'reading'|'read';sessionId:string|null;cursor:number;sentenceCursor:number;resuming:boolean;contentCurrent:boolean};
  practice:{state:'not_started'|'in_progress'|'answered';sessionId:string|null;summary:ClassroomPracticeSummary}};
export type CourseProjectActivity={projectId:string;unitId:string;title:string;definitionFingerprint:string;definitionCurrent:boolean;stageId:string;
  totalStages:number;draftStages:number;submittedStages:number;reviewedStages:number;readyStages:number;updatedAt:string};
export type SourceCourseUnitCheckActivity={current:{checkId:string;definitionFingerprint:string;title:string;lessonId:string;
  targets:Array<{lessonId:string;title:string;objective:string}>;questionCount:number;activity:CourseLessonActivity;
  /** Estimate tier per target from this set's first answers (232 §3.3); never formal mastery. */
  objectives:ObjectiveEstimate[];
  contentReview:'pending';formalMeasurementEligible:false}|null;
  archived:Array<{checkId:string;definitionFingerprint:string;sessionId:string;lessonId:string;title:string;summary:ClassroomPracticeSummary;updatedAt:string}>};
export type SourceCourseJourney={lessons:CourseLessonActivity[];projects:CourseProjectActivity[];unitCheck:'not_configured'|SourceCourseUnitCheckActivity;
  /** 232 §6: the pre-course short test of an AI or source course, same shape as the independent check. */
  baselineCheck:'not_configured'|SourceCourseUnitCheckActivity;
  /** Estimate tier only (232 §3.3); never formal mastery. */
  objectives?:ObjectiveEstimate[]};
