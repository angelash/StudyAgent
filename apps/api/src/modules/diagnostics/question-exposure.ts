import type { DiagnosticSession, Subject } from '@study-agent/contracts';
import type { InMemoryStoreService } from '../../infrastructure/in-memory-store.service';
import { originalPaperExposure } from './paper-exposure';
import { questionExposureIdentity } from './question-exposure-identity';

type Snapshot = DiagnosticSession['questionSnapshots'][number];

/** Read only the relevant current packets, bounded by the store selector limit. */
export function currentExposureKeys(store: InMemoryStoreService, questionIds: Iterable<string>) {
  const ids = [...new Set(questionIds)], keys = new Map<string, string>();
  for (let offset = 0; offset < ids.length; offset += 1000) {
    const batch = ids.slice(offset, offset + 1000);
    const documents = new Map(store.select('questionDocuments', { questionId: batch }).map(doc => [doc.questionId, doc]));
    const schemas = new Map(store.select('questionAnswerSchemas', { questionId: batch }).map(schema => [schema.questionId, schema]));
    for (const question of store.select('questions', { id: batch })) {
      const key = questionExposureIdentity(question.subject, { stem: question.stem, answer: question.answer,
        document: documents.get(question.id), answerSchema: schemas.get(question.id) });
      if (key) keys.set(question.id, key);
    }
  }
  return keys;
}

/** A reservation counts even when unfinished. Prefer the retained face over the live question:
 * republishing an edited question must not erase previous exposure to its old wording. */
export function questionExposure(store: InMemoryStoreService, studentId: string, subject: Subject, candidateIds: Iterable<string>, excludeSessionId?: string) {
  const seen = new Set<string>(), previous = new Set<string>(), lookup = originalPaperExposure(store, studentId);
  function retain(id: string, snapshot?: Snapshot) {
    seen.add(id);
    const key = snapshot && questionExposureIdentity(subject, snapshot);
    if (key) previous.add(key);
    else lookup.add(id);
  }
  for (const session of store.select('diagnosticSessions', { studentId })) {
    if (excludeSessionId !== undefined && session.id === excludeSessionId) continue;
    for (const snapshot of session.questionSnapshots) {
      if (session.subject && session.subject !== subject) seen.add(snapshot.id);
      else retain(snapshot.id, snapshot);
    }
  }
  for (const practice of store.select('practiceSessions', { studentId })) {
    if (practice.subject && practice.subject !== subject) {
      for (const id of practice.questionIds) seen.add(id);
      continue;
    }
    const snapshots = new Map(practice.snapshots?.map(snapshot => [snapshot.id, snapshot]));
    for (const id of practice.questionIds) retain(id, snapshots.get(id));
  }
  const keys = currentExposureKeys(store, [...candidateIds, ...lookup]);
  for (const id of lookup) {
    seen.add(id);
    const key = keys.get(id);
    if (key) previous.add(key);
  }
  const aliases = new Set<string>();
  for (const [id, key] of keys) if (!seen.has(id) && previous.has(key)) {
    aliases.add(id);
    seen.add(id);
  }
  return { seen, keys, aliases };
}

/** An original paper can be opened after a diagnostic session was started. */
export function paperExposed(store: InMemoryStoreService, studentId: string, subject: Subject, snapshot: Snapshot) {
  const ids = originalPaperExposure(store, studentId);
  if (ids.has(snapshot.id)) return true;
  if (!ids.size) return false;
  const key = questionExposureIdentity(subject, snapshot);
  return !!key && [...currentExposureKeys(store, ids).values()].includes(key);
}
