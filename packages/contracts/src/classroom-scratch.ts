import type { DrawingStroke } from './answer-protocol';
import type { ScratchReviewLine } from './scratch-math';

export type ClassroomScratchDraft = {
  strokes:DrawingStroke[];
  /** Untrusted client-side transcription. Only correctedText can be reviewed. */
  recognitionText:string;
  correctedText:string;
};
export type ClassroomScratchCommand = ClassroomScratchDraft & {
  questionId:string;
  requestKey:string;
  previousCount:number;
  review:boolean;
};
export type ClassroomScratchVersion = ClassroomScratchDraft & {
  id:string;
  at:string;
  beforeAnswer:boolean;
  review?:ScratchReviewLine[];
};
export type ClassroomScratchHistory = {
  questionId:string;
  versions:ClassroomScratchVersion[];
  canReview:boolean;
};
