'use client';
import { sharedRequest, type SharedReadScope } from './shared-resource';

export type LearnerSummary = { id: string; nickname: string; grade: number; minor?: boolean };

// Learner profiles the signed-in account may open. Shared across the page.
export function loadLearners(signal?: AbortSignal, scope?: SharedReadScope) {
  return sharedRequest<LearnerSummary[]>('/learning/students', { signal, scope });
}
