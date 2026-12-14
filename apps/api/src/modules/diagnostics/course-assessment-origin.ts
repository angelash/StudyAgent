import { BadRequestException, ConflictException } from '@nestjs/common';
import { unitTargetAtomIds, type CourseAssessmentOrigin, type DiagnosticSession, type DiagnosticStart, type LearningScope, type Subject } from '@study-agent/contracts';
import type { InMemoryStoreService } from '../../infrastructure/in-memory-store.service';
import { atomDefinitionFingerprint } from './measurement-definition';
import { blueprintContentHash } from './assessment-blueprint';

/** Resolve only the active revision. Client-supplied knowledge definitions are never trusted. */
export function currentCourseOrigin(store: InMemoryStoreService, studentId: string, subject: Subject, scope: LearningScope | null,
  courseId: string, unitId: string): CourseAssessmentOrigin {
  const course = store.find('studioCourses', { id: courseId, studentId, subject });
  const unit = course?.units.find(row => row.id === unitId);
  if (!course || course.source !== 'studyagent_curriculum' || course.status === 'draft' || !unit)
    throw new BadRequestException('请核对当前档案、教材课程和单元');
  if (!scope || scope.studentId !== studentId || scope.subject !== subject || scope.version !== course.scopeVersion ||
      scope.grade !== course.grade || scope.term !== course.term || scope.textbookVersion !== course.textbookVersion)
    throw new ConflictException('已确认范围与原课程不一致，请按当前范围重新确认课程');
  const ids = unitTargetAtomIds(unit);
  if (!ids.length || ids.some(id => !course.focusAtomIds.includes(id) || !scope.learnedAtomIds.includes(id)))
    throw new ConflictException('本单元目标与当前学习范围不一致，请重新核对课程');
  const atoms = store.select('knowledgeAtoms', { id: ids, subject });
  const targetVersions = ids.map(atomId => {
    const atom = atoms.find(row => row.id === atomId);
    if (!atom || atom.status !== 'published' || atom.grade > scope.grade ||
        unit.lessons.some(lesson => lesson.kind === 'learn' && lesson.atomId === atomId && lesson.teaching && lesson.teaching.atomVersion !== atom.version))
      throw new ConflictException('本单元知识定义已变化，请按当前定义重新确认课程');
    return { atomId, version: atom.version, fingerprint: atomDefinitionFingerprint(atom) };
  });
  return { courseId, unitId, courseRevision: course.contentRevision ?? 0, courseFingerprint: course.fingerprint, targetVersions };
}

export function sameCourseUnit(session: DiagnosticSession, origin: CourseAssessmentOrigin, scope: LearningScope | null) {
  return Boolean(scope && session.courseOrigin && session.scopeSnapshot.id === scope.id &&
    session.scopeSnapshot.version === scope.version && blueprintContentHash(session.courseOrigin) === blueprintContentHash(origin));
}

/** A coverage row alone is not an assigned question. Check the frozen items as well. */
export function courseTargetsCovered(session: DiagnosticSession) {
  const targets = session.courseOrigin?.targetVersions;
  return Boolean(targets?.length && targets.every(target =>
    session.coverage.some(row => row.role === 'target' && row.atomId === target.atomId && row.selected > 0) &&
    session.itemSnapshots.some(item => item.atomId === target.atomId && session.itemIds.includes(item.id))));
}

export function prepareCourseOrigin(store: InMemoryStoreService, command: DiagnosticStart, scope: LearningScope) {
  const reference = command.courseOrigin;
  if (!reference) return;
  const { studentId, subject, intent } = command;
  if (!['baseline', 'verification'].includes(intent) || command.teachingOrigin || command.includePrerequisites ||
      command.planId || command.hypothesisId || command.reviewTaskId || 'reportOrigin' in command)
    throw new BadRequestException('单元核查仅使用本单元全部目标，不能合并其他评测来源');
  const origin = currentCourseOrigin(store, studentId, subject, scope, reference.courseId, reference.unitId);
  if (reference.courseRevision !== origin.courseRevision || reference.courseFingerprint !== origin.courseFingerprint)
    throw new ConflictException('课程修订已变化，请返回课程重新选择单元');
  if (command.targetAtomIds && (command.targetAtomIds.length !== origin.targetVersions.length ||
      origin.targetVersions.some(target => !command.targetAtomIds!.includes(target.atomId))))
    throw new BadRequestException('请完整保留本单元的全部目标');
  if (intent === 'verification' && !store.select('diagnosticSessions', { studentId, subject, intent: 'baseline', status: 'completed' })
    .some(session => sameCourseUnit(session, origin, scope) && courseTargetsCovered(session)))
    throw new ConflictException('请先完成本单元课前摸底，每个目标至少需要一道实际入选的目标题');
  return origin;
}
