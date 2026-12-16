import {
  courseCalendarInputSchema, type CourseCalendarBasis, type CourseCalendarEntry, type CourseCalendarInput,
  type CourseCalendarLesson, type CourseCalendarPreview,
} from '@study-agent/contracts';
import { calendarDigest } from './guidance-calendar-preview';
import {
  calendarLoadByLocalDate, calendarLocalMinute, canonicalTimeZone, localMinuteChoices, unionCalendarIntervals,
} from './guidance-calendar-time';

// UTC is only a counter for date labels. Actual instants are resolved with the selected zone's rules.
const dayMs = 86_400_000;
const dateLabel = (value: number) => new Date(value).toISOString().slice(0, 10);
const weekday = (value: number) => new Date(value).getUTCDay() || 7;

function selection(value: unknown, basis: CourseCalendarBasis) {
  const input = courseCalendarInputSchema.parse(value);
  const ids = new Set(input.lessonIds);
  const lessons = basis.lessons.filter(row => ids.has(row.lessonId));
  if (lessons.length !== ids.size || new Set(lessons.map(row => row.lessonId)).size !== ids.size) {
    throw new Error('课节与当前课程不匹配，请重新选择。');
  }
  if (lessons.some(row => !Number.isInteger(row.minutes) || row.minutes <= 0)) {
    throw new Error('当前课节的学习时长无效，请重新读取课程。');
  }
  input.lessonIds = lessons.map(row => row.lessonId);
  input.timeZone = canonicalTimeZone(input.timeZone);
  input.weekdays.sort((a, b) => a - b);
  input.moves?.sort((a, b) => input.lessonIds.indexOf(a.lessonId) - input.lessonIds.indexOf(b.lessonId));
  return { input, lessons };
}

function slot(lesson: CourseCalendarLesson, localDate: string, localTime: string, input: CourseCalendarInput,
  now: number, earliest: number, occupied: number, busy: { start: number; end: number }[]): CourseCalendarEntry | string {
  const choices = localMinuteChoices({ localDate, localTime }, input.timeZone);
  if (!choices.length) return '时区切换导致当地时间不存在';
  if (choices.length > 1) return '时区切换导致当地时间重复，请换个时间';
  const { instant, offsetMinutes } = choices[0];
  const start = Date.parse(instant), end = start + lesson.minutes * 60_000;
  if (start <= now) return '开始时间已过';
  if (start < earliest) return '早于前一课结束时间';
  if (calendarLocalMinute(end - 1, input.timeZone).localDate !== localDate) return '课节会跨到下一天';
  if (busy.some(event => start < event.end && end > event.start)) return '与已有日程冲突';
  if (occupied + lesson.minutes > input.dailyBudgetMinutes) return '超过每日学习预算';
  return {
    ...lesson, entryId: lesson.lessonId, localDate, localTime, offsetMinutes,
    startsAt: instant, endsAt: new Date(end).toISOString(),
  };
}

/** A lesson stays intact. A manual move is an exact request, never a hint to silently shift it. */
export function buildCourseCalendarPreview(value: unknown, basis: CourseCalendarBasis, now: string): CourseCalendarPreview {
  const { input, lessons } = selection(value, basis);
  const current = Date.parse(now);
  const today = Date.parse(calendarLocalMinute(current, input.timeZone).localDate);
  const first = Date.parse(input.startDate), last = Date.parse(input.targetDate);
  if (first < today || last > today + 90 * dayMs) throw new Error('请在当地今天至未来 90 天内选择日期。');

  const events = unionCalendarIntervals(basis.events).filter(event =>
    calendarLocalMinute(Date.parse(event.startsAt), input.timeZone).localDate <= input.targetDate &&
    calendarLocalMinute(Date.parse(event.endsAt) - 1, input.timeZone).localDate >= input.startDate);
  const busy = events.map(row => ({ start: Date.parse(row.startsAt), end: Date.parse(row.endsAt) }));
  const load = calendarLoadByLocalDate(events, input.timeZone);
  const occupied = new Map(load.map(row => [row.localDate, row.occupiedMinutes]));
  const planned = new Map<string, number>();
  const moves = new Map(input.moves?.map(row => [row.lessonId, row]));
  const entries: CourseCalendarEntry[] = [], warnings = new Set<string>();
  const budgetMinutes = input.dailyBudgetMinutes;
  let cursor = first, earliest = 0;
  for (const lesson of lessons) {
    const move = moves.get(lesson.lessonId);
    if (move) {
      cursor = Date.parse(move.localDate);
      if (cursor < first || cursor > last || !input.weekdays.includes(weekday(cursor))) {
        warnings.add('《' + lesson.title + '》调整的日期不在所选学习日内。');
        break;
      }
    }
    if (lesson.minutes > budgetMinutes) {
      warnings.add('《' + lesson.title + '》需要 ' + lesson.minutes + ' 分钟，请提高每日预算。');
      break;
    }
    let chosen: CourseCalendarEntry | undefined;
    for (; cursor <= last; cursor += dayMs) {
      if (!input.weekdays.includes(weekday(cursor))) continue;
      const day = dateLabel(cursor), already = planned.get(day) ?? 0, other = occupied.get(day) ?? 0;
      if (!move && already + lesson.minutes > budgetMinutes) continue;
      const after = earliest ? calendarLocalMinute(earliest, input.timeZone) : null;
      const start = after?.localDate === day && after.localTime > input.localTime ? after.localTime : input.localTime;
      const result = slot(lesson, day, move?.localTime ?? start, input, current, earliest, other + already, busy);
      if (typeof result === 'string') {
        if (move) {
          warnings.add('《' + lesson.title + '》' + day + ' ' + move.localTime + ' ' + result + '，请重新调整。');
          break;
        }
        warnings.add(day + ' ' + start + ' ' + result + '，已跳过该时段。');
        continue;
      }
      chosen = result;
      planned.set(day, already + lesson.minutes);
      break;
    }
    if (!chosen) break;
    entries.push(chosen);
    earliest = Date.parse(chosen.endsAt);
  }
  const remaining = lessons.slice(entries.length);
  if (remaining.length) warnings.add('还有 ' + remaining.length + ' 节课未安排，请调整时间、预算或所选课节。');
  const days = [...new Set([...planned.keys(), ...occupied.keys()])].sort()
    .filter(day => day >= input.startDate && day <= input.targetDate && input.weekdays.includes(weekday(Date.parse(day))))
    .map(localDate => {
      const occupiedMinutes = occupied.get(localDate) ?? 0, candidateMinutes = planned.get(localDate) ?? 0;
      const totalMinutes = occupiedMinutes + candidateMinutes;
      return { localDate, occupiedMinutes, candidateMinutes, totalMinutes, budgetMinutes, overBudget: totalMinutes > budgetMinutes };
    });
  const preview = {
    input, courseTitle: basis.courseTitle, entries, days, remaining,
    warnings: [...warnings], canConfirm: !remaining.length,
  };
  const fingerprint = calendarDigest({ protocol: 'course-calendar-v1', course: basis.courseFingerprint, events, preview });
  return { ...preview, fingerprint };
}
