import { z } from 'zod';
import type { GuidanceCalendarDayLoad } from './guidance-calendar';

const id = z.string().min(1).max(400);
const localTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const move = z.object({ lessonId: id, localDate: z.iso.date(), localTime }).strict();

/** Only a course and lesson selection are accepted. The server loads titles, links and durations. */
export const courseCalendarInputSchema = z.object({
  courseKind: z.enum(['source', 'classroom']),
  courseId: id,
  lessonIds: z.array(id).min(1).max(100),
  startDate: z.iso.date(),
  targetDate: z.iso.date(),
  timeZone: z.string().max(100).regex(/^[A-Za-z][A-Za-z0-9_+./-]*$/),
  localTime,
  weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  dailyBudgetMinutes: z.number().int().min(10).max(180),
  moves: z.array(move).max(100).optional(),
}).strict().superRefine((input, context) => {
  const selected = new Set(input.lessonIds);
  if (selected.size !== input.lessonIds.length || new Set(input.weekdays).size !== input.weekdays.length) {
    context.addIssue({ code: 'custom', message: '课节和学习日不能重复选择。' });
  }
  if (input.startDate > input.targetDate) {
    context.addIssue({ code: 'custom', message: '目标日期不能早于开始日期。' });
  }
  const changed = input.moves?.map(row => row.lessonId) ?? [];
  if (new Set(changed).size !== changed.length || changed.some(key => !selected.has(key))) {
    context.addIssue({ code: 'custom', message: '只能调整已选课节，每节课只能指定一个时间。' });
  }
});

export type CourseCalendarInput = z.infer<typeof courseCalendarInputSchema>;
export type CourseCalendarLesson = {
  lessonId: string; title: string; minutes: number; practiceQuestions?: number; href: string;
};
export type CourseCalendarBasis = {
  courseFingerprint: string;
  courseTitle: string;
  lessons: CourseCalendarLesson[];
  events: { startsAt: string; endsAt: string }[];
};
export type CourseCalendarEntry = CourseCalendarLesson & {
  entryId: string;
  localDate: string;
  localTime: string;
  offsetMinutes: number;
  startsAt: string;
  endsAt: string;
};
export type CourseCalendarPreview = {
  input: CourseCalendarInput;
  courseTitle: string;
  entries: CourseCalendarEntry[];
  days: GuidanceCalendarDayLoad[];
  remaining: CourseCalendarLesson[];
  warnings: string[];
  canConfirm: boolean;
  fingerprint: string;
};
