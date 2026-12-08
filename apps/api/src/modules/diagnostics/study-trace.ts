import type { KnowledgeAtom, StudyTraceNode } from '@study-agent/contracts';
import { atomDefinitionFingerprint } from './measurement-definition';

/** Read projection. Current-only ancestors carry structure but no assessment evidence. */
export function studyTrace(snapshots: KnowledgeAtom[], curriculum: KnowledgeAtom[]): StudyTraceNode[] {
  const frozen = new Map(snapshots.map(atom => [atom.id, atom]));
  const published = new Map(curriculum.map(atom => [atom.id, atom]));
  const rows = new Map<string, StudyTraceNode>();

  function add(id: string) {
    if (rows.has(id)) return;
    const original = frozen.get(id), current = published.get(id);
    const atom = original ?? current;
    if (!atom) return;
    const matches = Boolean(current && (!original || atomDefinitionFingerprint(original) === atomDefinitionFingerprint(current)));
    rows.set(id, { id, name: atom.name, grade: atom.grade, term: atom.term, version: atom.version,
      prerequisiteIds: atom.prerequisiteIds, basis: original ? 'assessment' : 'curriculum', current: matches });
  }

  for (const atom of snapshots) add(atom.id);
  const direct = new Set(snapshots.flatMap(atom => atom.prerequisiteIds));
  for (const id of direct) {
    add(id);
    for (const ancestor of rows.get(id)?.prerequisiteIds ?? []) add(ancestor);
  }
  return [...rows.values()];
}
