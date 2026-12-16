import { ConflictException } from '@nestjs/common';
import type { CourseCraftView, SourceCourseContent } from '@study-agent/contracts';
import type { InMemoryStoreService } from '../../infrastructure/in-memory-store.service';
import type { TaskRow } from '../../infrastructure/task-repository';
import type { ClassroomSessionRecord } from './classroom.service';
import { classroomFingerprint } from './classroom-curriculum';
import { assertTeachingOutput } from '../ai/teaching-output-guard';
import { learnerAudience } from '../ai/learner-audience';
import { craftDiagnosisCurrent } from './course-craft-diagnosis';
import { courseSourceStatus } from './source-course-selection';
import { sourceCourseLesson, sourceDigest, type SourceCourseRecord } from './source-course-content';
import { SOURCE_COURSE_PIPELINE, checkCourseOutline, checkCourseReview, checkPipelineLesson, generationDigest,
  generationFingerprint, savedReviewPayload } from './source-course-pipeline';

export function validateCourseCheckpoint(store: InMemoryStoreService, row: SourceCourseRecord) {
  const generation = row.generation!;
  assertTeachingOutput([generation.outline, generation.lessons], learnerAudience(store, row.studentId), 'course_output_withheld');
  const invalid = () => { throw Error('course_checkpoint_incompatible'); };
  if (generation.version !== SOURCE_COURSE_PIPELINE || generation.inputFingerprint !== generationFingerprint(row, generation.input)) invalid();
  if (generation.outline) {
    checkCourseOutline(generation.outline, row);
    if (generation.outlineFingerprint && generation.outlineFingerprint !== generationDigest(generation.outline)) invalid();
  }
  if (generation.lessons.length > (generation.outline?.lessons.length ?? 0)) invalid();
  for (const [index, lesson] of generation.lessons.entries()) {
    checkPipelineLesson(lesson.initial, row, index);
    checkPipelineLesson(lesson.final, row, index);
    if (lesson.draftFingerprint && lesson.draftFingerprint !== generationDigest(lesson.initial)) invalid();
    if (lesson.review) {
      if (lesson.review.inputFingerprint !== generationDigest(lesson.initial) || lesson.review.outputFingerprint !== generationDigest(lesson.final) ||
        lesson.review.modelId !== generation.modelId) invalid();
      const review = checkCourseReview(savedReviewPayload(lesson.initial, lesson.final, lesson.review), row, index);
      if (generationDigest(review.lesson ?? lesson.initial) !== lesson.review.outputFingerprint) invalid();
    }
  }
}

/** Bind a stopped task to the exact requested boundary. Missing through is the legacy full course. */
export function requestedBoundary(row: SourceCourseRecord, task: TaskRow) {
  const count = row.generation?.outline?.lessons.length ?? 0;
  const through = task.payload.through;
  if (through === undefined) return count;
  if (typeof through !== 'number' || !Number.isInteger(through) || through < 1 || through > count || !row.craft?.outlineConfirmed ||
    task.payloadHash !== sourceDigest({courseId:row.id, through}) || row.generation!.lessons.length > through)
    throw Error('course_checkpoint_incompatible');
  return through;
}

export function checkPreviewInputs(store: InMemoryStoreService, course: SourceCourseRecord) {
  if (!course.craft?.outlineConfirmed || !course.generation?.outline || course.generation.inputFingerprint !== generationFingerprint(course, course.input) ||
    course.generation.modelId !== course.input.modelId || courseSourceStatus(store, course) !== 'current' || !craftDiagnosisCurrent(store, course))
    throw new ConflictException('课程来源、模型或学习范围已变化，请保留原课堂并重新规划。');
}

const lessonKey = (row: SourceCourseRecord, index: number) => 'source:' + row.id + ':' + (index + 1);
export const receiptKind = (index: number) => 'craft-lesson:' + index;
export function lessonDigest(row: SourceCourseRecord, index: number, content = row.result) {
  const generation = row.generation!;
  const raw = content ? content.lessons[index] : generation.lessons[index]?.final;
  return generationDigest({ id:lessonKey(row, index), input:generation.inputFingerprint, outline:generation.outlineFingerprint,
    next:index + 1 < (content?.lessons.length ?? generation.outline!.lessons.length), raw });
}

/** An adopted lesson already has a frozen presentation, answer keys and learner history. */
export function checkAdoptedLessons(row: SourceCourseRecord, content: SourceCourseContent) {
  for (const request of row.requests) {
    if (!request.kind.startsWith('craft-lesson:')) continue;
    const index = Number(request.kind.slice('craft-lesson:'.length));
    if (request.hash !== lessonDigest(row,index,content))
      throw new ConflictException('已先行采用的课时和相邻入口不能覆盖。请先确认整课，再通过课程修订保留原课堂。');
  }
}

/** Draft access is limited to an exact, already adopted lesson. Never construct a partially active course. */
export function adoptedIndex(row: SourceCourseRecord, viewerId: string, lessonId: string) {
  if (!row.craft?.outlineConfirmed || row.ownerUserId !== viewerId || !row.generation?.outline ||
    row.versioning || row.confirmedAt || row.status === 'active' || row.status === 'archived') return -1;
  const index = row.generation.lessons.findIndex((_, i) => lessonKey(row,i) === lessonId);
  if (index < 0 || row.generation.outlineFingerprint !== generationDigest(row.generation.outline) ||
    row.generation.inputFingerprint !== generationFingerprint(row,row.generation.input)) return -1;
  const entry = row.generation.lessons[index], review = entry.review;
  if (!review || review.decision === 'uncertain' || review.outputFingerprint !== generationDigest(entry.final) ||
    review.modelId !== row.generation.modelId || !row.requests.some(request => request.kind === receiptKind(index) && request.hash === lessonDigest(row,index))) return -1;
  return index;
}

export function adoptedSessions(row: SourceCourseRecord, viewerId: string, sessions: ClassroomSessionRecord[]) {
  if (!row.craft || row.ownerUserId !== viewerId || row.confirmedAt || row.versioning) return [];
  return sessions.flatMap(session => {
    if (session.ownerUserId !== viewerId || session.sourceCourseId !== row.id || session.courseId !== row.id ||
      session.studentId !== row.studentId || session.sourceCheckId) return [];
    const index = adoptedIndex(row,viewerId,session.lessonId);
    if (index < 0) return [];
    const lesson = sourceCourseLesson(row,index);
    if (!lesson || session.contentFingerprint !== classroomFingerprint(lesson)) return [];
    return [{lessonId:session.lessonId,sessionId:session.id,title:lesson.title,index}];
  }).sort((a,b)=>a.index-b.index);
}

export function craftPreview(store: InMemoryStoreService, row: SourceCourseRecord, task: TaskRow | null, parked: boolean): CourseCraftView['preview'] {
  if (!row.craft?.outlineConfirmed || !row.generation?.outline || row.confirmedAt || row.versioning ||
    !parked && !row.requests.some(request=>request.kind.startsWith('craft-lesson:'))) return;
  const sessions = adoptedSessions(row,row.ownerUserId,store.select('classroomSessions',{ownerUserId:row.ownerUserId,sourceCourseId:row.id}));
  if (!parked && !sessions.length) return;
  const {lessons,outline,inputFingerprint,outlineFingerprint} = row.generation;
  const reviewed = lessons.filter(lesson => lesson.review).length, planned = outline.lessons.length;
  const fingerprint = generationDigest({courseId:row.id,task:row.taskId,revision:row.revision,inputFingerprint,outlineFingerprint,
    lessons:lessons.map(lesson=>lesson.review?.outputFingerprint)});
  const latest = sessions.at(-1);
  const result: NonNullable<CourseCraftView['preview']> = {planned,reviewed,fingerprint,
    ...(latest ? {sessionId:latest.sessionId,lessonId:latest.lessonId,lessonIndex:latest.index,lessonTitle:latest.title} : {})};
  if (parked) {
    try {
      checkPreviewInputs(store,row);
      if (!task || reviewed !== requestedBoundary(row,task) || reviewed >= planned || !reviewed) throw Error();
      validateCourseCheckpoint(store,row);
    } catch {
      result.blocked = true;
      return result;
    }
    const {final,review} = lessons[reviewed-1];
    if (review && review.decision !== 'uncertain' && latest?.index !== reviewed-1) {
      const {title,objective,introduction,summary} = final;
      result.lesson = {id:lessonKey(row,reviewed-1),title,objective,introduction,summary};
    }
  }
  return result;
}
