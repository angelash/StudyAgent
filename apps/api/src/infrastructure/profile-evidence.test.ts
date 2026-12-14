import { describe, expect, it } from 'vitest';
import { profileEvidence, type FormalProfile, type ScheduledReview } from '../../../web/lib/profile-evidence';
import type { SourceCourseEstimateSummary } from '@study-agent/contracts';

describe('learner profile evidence', () => {
  const context = { studentId: 'child', subject: 'math' as const };
  const formal = { ...context, estimates: [{ atomId: 'known', status: 'learning', scoredCount: 2 },
    { atomId: 'blank', status: 'unknown', scoredCount: 0 }] } as FormalProfile;
  it('separates estimates and actual reviews without borrowing adult, sibling or other-subject evidence', () => {
    const contexts = [context, { ...context, studentId: null }, { ...context, subject: 'english' }, { ...context, studentId: 'sibling' }];
    const courses = contexts.map((row,index) => ({ ...row, courseId: String(index), likelyMet: 4 })) as SourceCourseEstimateSummary[];
    const reviews = contexts.map(row => ({ ...row, status: 'pending', due: true, dueAt:'2030-01-01' })) as ScheduledReview[];
    reviews.push({ ...reviews[0], status: 'completed' }, { ...reviews[0], status: 'in_progress' },
      { ...reviews[0], retentionReadiness: { canStart: false } } as ScheduledReview);
    const result = profileEvidence(context, courses, formal, reviews);
    expect(result.courses).toEqual([courses[0]]);
    expect(result.measured).toEqual([formal.estimates[0]]);
    expect(result.scheduled).toHaveLength(3);
    expect(result.scheduled[0].status).toBe('in_progress');
    expect(result).toMatchObject({ ready: 1, completed: 1 });
  });
  it('does not infer a retest date and rejects stale formal records', () => {
    expect(profileEvidence(context, [], formal, [])).toMatchObject({ scheduled: [], completed: 0, ready: 0 });
    expect(() => profileEvidence(context, [], { ...formal, studentId: 'other' }, [])).toThrow('学习档案');
  });
});
