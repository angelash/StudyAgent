import { describe, expect, it } from 'vitest';
import type { CourseCalendarBasis, CourseCalendarInput } from '@study-agent/contracts';
import { buildCourseCalendarPreview as preview } from './course-calendar-preview';

const now = '2026-10-29T15:15:00.000Z';
const input = (changes: Partial<CourseCalendarInput> = {}): CourseCalendarInput => ({
  courseKind: 'classroom', courseId: 'adult', lessonIds: ['c', 'a', 'b'],
  startDate: '2026-10-30', targetDate: '2026-11-04', weekdays: [5, 1, 2, 3],
  localTime: '19:00', timeZone: 'Asia/Shanghai', dailyBudgetMinutes: 30,
  ...changes,
});
const basis = (events: CourseCalendarBasis['events'] = []): CourseCalendarBasis => ({
  courseTitle: '测试课', courseFingerprint: 'revision-1', events,
  lessons: ['a', 'b', 'c'].map(lessonId => ({
    lessonId, title: '课节 ' + lessonId, minutes: 15, href: '/lesson/' + lessonId,
  })),
});
const busy = (startsAt: string, endsAt: string) => ({ startsAt, endsAt });
const move = { lessonId: 'b', localDate: '2026-11-02', localTime: '17:20' };

describe('personal course calendar preview', () => {
  it('keeps syllabus order, stable identities and exact times, skipping unselected weekdays', () => {
    const request = input(), source = basis(), before = JSON.stringify({ request, source });
    const result = preview(request, source, now);
    expect(JSON.stringify({ request, source })).toEqual(before);
    expect(result.canConfirm).toBe(true);
    expect(result.entries.map(row => [row.entryId, row.localDate, row.localTime, row.offsetMinutes])).toEqual([
      ['a', '2026-10-30', '19:00', 480], ['b', '2026-10-30', '19:15', 480], ['c', '2026-11-02', '19:00', 480],
    ]);
    expect(result.entries[0]).toMatchObject({ href: '/lesson/a', startsAt: '2026-10-30T11:00:00.000Z' });
    expect(result.entries[0].endsAt).toBe(result.entries[1].startsAt);
    expect(result.days.map(day => day.totalMinutes)).toEqual([30, 15]);
    expect(preview(result.input, source, '2026-10-29T15:15:30Z')).toEqual(result);
  });

  it('counts overlapping and cross-midnight events once per local day and accepts adjacent minutes', () => {
    const source = basis([
      busy('2026-10-29T15:55:00Z', '2026-10-29T16:10:00Z'),
      busy('2026-10-29T16:01:00Z', '2026-10-29T16:08:00Z'),
      busy('2026-10-30T10:55:00Z', '2026-10-30T11:00:00Z'),
    ]);
    const result = preview(input(), source, now);
    expect(result.days[0]).toMatchObject({ occupiedMinutes: 15, candidateMinutes: 15, totalMinutes: 30 });
    expect(result.entries.map(row => row.localDate)).toEqual(['2026-10-30', '2026-11-02', '2026-11-02']);
    expect(result.canConfirm).toBe(true);
  });

  it('automatically skips a conflict but never drops an unplaced lesson to enable confirmation', () => {
    const result = preview(input({ targetDate: '2026-11-02' }), basis([
      busy('2026-10-30T11:02:00Z', '2026-10-30T11:12:00Z'),
    ]), now);
    expect(result.canConfirm).toBe(false);
    expect(result.warnings.join()).toContain('已有日程冲突');
    expect(result.entries.map(row => row.entryId)).toEqual(['a', 'b']);
    expect(result.remaining).toEqual(basis().lessons.slice(2));
  });

  it('honors an exact move and refuses to reinterpret it when the day is full or busy', () => {
    const request = input({ moves: [move] });
    const result = preview(request, basis(), now);
    expect(result.entries[1]).toMatchObject(move);
    expect(result.canConfirm).toBe(true);
    const occupied = preview(request, basis([busy('2026-11-02T09:20:00Z', '2026-11-02T09:30:00Z')]), now);
    expect(occupied.canConfirm).toBe(false);
    expect(occupied.input.moves).toEqual([move]);
    expect(occupied.remaining.map(row => row.lessonId)).toEqual(['b', 'c']);
    expect(preview(request, basis([busy('2026-11-02T07:00:00Z', '2026-11-02T07:20:00Z')]), now).canConfirm).toBe(false);
  });

  it.each([
    ['2026-10-30', '19:14'], ['2026-10-31', '19:30'], ['2026-11-05', '16:00'], ['2026-11-03', '23:50'],
  ])('does not move a lesson out of order, outside the selected days or past midnight (%s %s)', (localDate, localTime) => {
    const result = preview(input({ moves: [{ ...move, localDate, localTime }] }), basis(), now);
    expect(result.canConfirm).toBe(false);
    expect(result.entries.map(row => row.entryId)).toEqual(['a']);
    expect(result.warnings.join()).toContain('课节 b');
  });

  it.each([
    ['2026-03-08', '02:30', '不存在'], ['2026-11-01', '01:30', '重复'],
  ])('rejects ambiguous and nonexistent wall clock minutes on %s', (day, localTime, reason) => {
    const request = input({
      startDate: day, targetDate: day, weekdays: [7], timeZone: 'America/Los_Angeles', localTime, lessonIds: ['a'],
    });
    const result = preview(request, basis(), day + 'T04:00:00Z');
    expect(result.canConfirm).toBe(false);
    expect(result.warnings.join()).toContain(reason);
  });

  it('binds confirmation to real busy instants and course content, independent of source event order', () => {
    const a = busy('2026-10-30T09:00:00Z', '2026-10-30T09:02:00Z');
    const b = busy('2026-10-30T09:10:00Z', '2026-10-30T09:12:00Z');
    const result = preview(input(), basis([a, b]), now);
    expect(preview(input(), basis([b, a]), now)).toEqual(result);
    expect(preview(input(), { ...basis([a, b]), courseFingerprint: 'revision-2' }, now).fingerprint).not.toEqual(result.fingerprint);
    const shifted = busy('2026-10-30T09:15:00Z', '2026-10-30T09:17:00Z');
    expect(preview(input(), basis([a, shifted]), now).fingerprint).not.toEqual(result.fingerprint);
  });

  it('rejects untrusted lesson data, duplicate ids or moves, invalid dates and excess horizons', () => {
    for (const request of [
      { ...input(), minutes: 5 }, input({ lessonIds: ['a', 'unknown'] }), input({ lessonIds: ['a', 'a'] }),
      input({ moves: [move, move] }), input({ moves: [move], lessonIds: ['a'] }), input({ weekdays: [2, 2] }),
      input({ targetDate: '2026-11-31' }), input({ startDate: '2026-10-28' }), input({ targetDate: '2027-02-01' }),
      input({ timeZone: 'Invalid/Nowhere' }), input({ localTime: '24:00' }), input({ dailyBudgetMinutes: 181 }),
    ]) expect(() => preview(request, basis(), now)).toThrow();
  });

  it('does not split an oversized lesson or silently move a past start into the current day', () => {
    const oversized = preview(input({ dailyBudgetMinutes: 10 }), basis(), now);
    expect(oversized.entries).toHaveLength(0);
    expect(oversized.remaining).toEqual(basis().lessons);
    const late = preview(input(), basis(), '2026-10-30T11:00:00Z');
    expect(late.entries[0].localDate).toBe('2026-11-02');
  });
});
