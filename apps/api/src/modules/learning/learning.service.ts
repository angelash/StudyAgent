import { RetentionService } from '../diagnostics/retention.service';
import { originalCourseForActivity,courseContentRevision } from './textbook-teaching-course-history';
import { legacyCalendarCreateSchema,legacyCalendarSessionSchema } from './guidance-calendar-record';
import { replayLegacyCalendarCommand,saveLegacyCalendarCommand } from './legacy-calendar-command';
import { ASSISTANT_PRACTICE_ANSWER_PROTOCOL, assistantPracticeLearnerDraftSchema, assistantPracticeLearnerResponseSchema,
  assistantPracticeHelpSchema, assistantPracticeCompleteSchema, type AssistantPracticeLearnerResponseInput } from '@study-agent/contracts';
import { assertAssistantPracticeWriter, assistantPracticeSessionRelation } from './assistant-practice-learner-policy';
import { assignmentStateView } from './assistant-practice-withdrawal-record';
import { assistantPracticeCommandHash, assistantPracticeCompletionFingerprint, assistantPracticeFeedback, assistantPracticeHint,
  assistantPracticePublicAttempt, ASSISTANT_DEMONSTRATION_NOTICE, assertAssistantPracticeGroupStart,
  type AssistantPracticeGroupStartRecord, type AssistantPracticeLearnerCommand } from './assistant-practice-learner-record';
import { canRegenerateStudioPages,readVerifiedStudioPage } from './studio-material-integrity.service';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, StreamableFile } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { materialVersion } from './source-course-selection';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { LearningMemory, PracticeAttempt, PracticeSession, QuestionAnswerSchema, QuestionRenderPayload, StudioActivity,
  StudioCourse, StudioLearningPack, StudioLearningPackPreview, StudioOverview, StudioSourceMaterial, StudioStudyPlan,
  StudioStudyPlanPreview, StudioWhiteboard, Subject } from '@study-agent/contracts';
import { answerProtocolIssue, answerDraftFenceSchema, answerDraftSaveSchema, whiteboardPresentation, WHITEBOARD_SPEECH_VERSION, studioCourseRequestIssue, studioCourseDraftSchema, studioCourseCreateSchema } from '@study-agent/contracts';
import { answerIdentity, answerDraftState, prepareAnswerDraft, assertAnswerDraftFence, sameAnswer } from '../../common/answer-draft';
import { InMemoryStoreService, InMemoryUserAccount,type InMemoryAuthSession } from '../../infrastructure/in-memory-store.service';
import { DomainEventBusService } from '../../infrastructure/domain-event-bus.service';
import { validate } from '../../common/validation';
import { StudentsService } from '../students/students.service';
import { DiagnosticsService } from '../diagnostics/diagnostics.service';
import { GuidanceService } from '../diagnostics/guidance.service';
import { gradeResponse } from '../diagnostics/scoring';
import { QuestionWorkspaceService } from '../question-workspace/question-workspace.service';
import { prepareScoringReview } from '../diagnostics/scoring-review';
import { eligibleMeasurements } from '../diagnostics/curriculum.service';
import { StudentMediaService } from '../student-media/student-media.service';
import { mediaModeAvailable } from '../student-media/media-normalization';
import { atomDefinitionFingerprint } from '../diagnostics/measurement-definition';
import { retentionDigest } from '../diagnostics/retention-anchor';
import { DIAGNOSIS_VERSION } from '../diagnostics/diagnosis';
import { buildStudioCourse } from './studio-course';
import { buildStudioWhiteboard } from './studio-whiteboard';
import { studioWhiteboardNarrationContext } from './studio-whiteboard-access';
import { StudioIntegrationService } from './studio-integration.service';
import { buildStudioStudyPlan } from './studio-study-plan';
import { SpeechService } from '../ai/speech.service';
import { PDFParse } from 'pdf-parse';
import { buildPdfWhiteboard } from './studio-pdf-whiteboard';
import { buildStudioLearningPack } from './studio-learning-pack';
import { assertStudioAssetAvailable,persistStudioMaterial, studioMaterialFile } from './studio-material-storage';
import { assertMaterialAccess, studioMaterialView, StudioMaterialRecord } from './studio-material-access';

export function studyDay(at = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: process.env.STUDY_TIMEZONE ?? 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}
function uploadFilename(value: string) {
  if ([...value].every(char => (char.codePointAt(0) ?? 0) <= 255)) {
    const decoded = Buffer.from(value, 'latin1').toString('utf8');
    if (!decoded.includes('\ufffd') && decoded !== value) return decoded;
  }
  return value;
}
const answerSchema = z.object({ questionId: z.string().min(1).max(180), requestKey: z.string().min(1).max(180),
  answer: z.unknown().optional(), disposition: z.enum(['answered', 'skip']).default('answered'), elapsedMs: z.number().int().min(0).max(3600000),
  draftFence: answerDraftFenceSchema.optional() }).strict();

@Injectable()
export class LearningService {
  constructor(private readonly store: InMemoryStoreService, private readonly students: StudentsService,
    private readonly diagnostics: DiagnosticsService, private readonly guidance: GuidanceService,
    private readonly workspace: QuestionWorkspaceService, private readonly events: DomainEventBusService, private readonly media: StudentMediaService,
    private readonly integrations: StudioIntegrationService, private readonly speech: SpeechService, private readonly retention:RetentionService) {}

  studentProfiles(user: InMemoryUserAccount) {
    const childIds = user.role === 'parent'
      ? this.store.select('bindings', { parentUserId: user.id, status: 'active' }).map(binding => binding.studentId) : [];
    const children = user.role === 'admin' ? this.store.inspect('students')
      : user.role === 'student' ? this.store.select('students', { userId: user.id })
      : childIds.length ? this.store.select('students', { id: childIds }) : [];
    return children
      .map(({ id, nickname, grade, minor }) => ({ id, nickname, grade, minor: minor !== false }));
  }

  studioOverview(user: InMemoryUserAccount, studentId: string | undefined, subject: Subject,catalog=false, courseId?: string, independent=false): StudioOverview {
    if (independent) {
      if (user.role === 'student') throw new ForbiddenException('学生学习身份不能进入成人独立学习');
      if (studentId || courseId) throw new BadRequestException('本人独立学习不能同时选择孩子或孩子课程');
      const speech = this.speech.capabilities();
      return { generatedAt: new Date().toISOString(), day: studyDay(), narrationAvailable: speech.available, speech,
        children: this.studentProfiles(user), selected: null, courses: [], feed: [], activities: [], plans: [], materials: [], studyPacks: [], whiteboards: [],
        integrations: { connectors: [], events: [] } };
    }
    if (courseId) {
      const requested = this.store.find('studioCourses', { id: courseId });
      if (!requested) throw new NotFoundException('课程不存在，请返回我的课程重新选择');
      this.students.assertCanAccessStudent(user, requested.studentId);
      if (studentId && studentId !== requested.studentId) throw new ConflictException('课程与所选学习档案不一致，请返回课程库');
      studentId = requested.studentId; subject = requested.subject;
    }
    const children = this.studentProfiles(user);
    if (studentId) this.students.assertCanAccessStudent(user, studentId);
    const selected = children.find(child => child.id === studentId) ?? children[0];
    const day = studyDay();
    const speechCapabilities = this.speech.capabilities();
    if (!selected) return { generatedAt: new Date().toISOString(), day, narrationAvailable: speechCapabilities.available,
      speech: speechCapabilities,
      children, selected: null, courses: [], feed: [], activities: [], plans: [], materials: [], studyPacks: [],
      whiteboards: [], integrations: { connectors: [], events: [] } };
    this.students.assertCanAccessStudent(user, selected.id);
    const profile = this.diagnostics.profile(user, selected.id, subject), scope = profile.scope;
    const learned = new Set(scope?.learnedAtomIds ?? []);
    const atoms = learned.size ? this.store.inspect('knowledgeAtoms').filter(atom => atom.status === 'published' && learned.has(atom.id))
      .map(({ id, name, strand, objective, grade, teaching }) => ({ id, name, strand, objective, grade,
        ...(teaching?.reviewStatus === 'approved' ? { teaching: structuredClone(teaching) } : {}) })) : [];
    const memory = this.memory(user, selected.id, subject);
    const feed = memory.feed.map(item => {
      const base = `/student/assessment?studentId=${encodeURIComponent(selected.id)}&subject=${subject}`;
      const href = item.target === 'plan' ? `${base}&view=plan${item.planId ? `&planId=${encodeURIComponent(item.planId)}` : ''}` :
        item.target === 'assessment' ? `${base}${item.sessionId ? `&session=${encodeURIComponent(item.sessionId)}` : ''}` :
          item.target === 'today' ? `/student/today?studentId=${encodeURIComponent(selected.id)}&subject=${subject}` : base;
      const kind: StudioOverview['feed'][number]['kind'] = ['review', 'plan_confirmation', 'assessment', 'activity', 'scope', 'evidence'].includes(item.kind)
        ? item.kind as StudioOverview['feed'][number]['kind'] : 'evidence';
      return { id: item.id, kind, priority: item.priority, title: item.title, reason: item.reason, href };
    });
    const courses = this.store.select('studioCourses', { studentId: selected.id, subject })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(course => {
        const sessions = this.store.select('classroomSessions', { ownerUserId: user.id, courseId: course.id })
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        return { ...course, learningProgress: { viewedLessonIds: [...new Set(sessions.filter(row => row.status === 'completed').map(row => row.lessonId))],
          startedLessonIds: [...new Set(sessions.map(row => row.lessonId))], lastLessonId: sessions[0]?.lessonId ?? null, updatedAt: sessions[0]?.updatedAt ?? null } };
      });
    const activities = this.store.select('studioActivities', { studentId: selected.id, subject })
      .sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50);
    const whiteboards = this.store.select('studioWhiteboards', { studentId: selected.id, subject })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const plans = this.store.select('studioStudyPlans', { studentId: selected.id, subject })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const materials = this.store.select('studioSourceMaterials', { studentId: selected.id, subject })
      .map(row => ({...studioMaterialView(row,catalog),...(catalog?{contentVersion:materialVersion(row)}:{})}))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const studyPacks = this.store.select('studioLearningPacks', { studentId: selected.id, subject })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return { generatedAt: new Date().toISOString(), day, narrationAvailable: speechCapabilities.available,
      speech: speechCapabilities, children,
      selected: { id: selected.id, nickname: selected.nickname, grade: selected.grade, subject, scope, atoms,
        estimates: profile.estimates.filter(estimate => learned.has(estimate.atomId)) },
      courses, feed, activities, plans, materials, studyPacks, whiteboards, integrations: this.integrations.overview(user, selected.id, subject) };
  }

  previewStudioStudyPlan(user: InMemoryUserAccount, input: unknown): StudioStudyPlanPreview {
    const command = validate(z.object({ studentId: z.string().min(1).max(180), subject: z.enum(['math', 'chinese', 'english', 'chemistry']),
      title: z.string().trim().min(3).max(180).optional(), goal: z.string().trim().min(5).max(1000),
      targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), firstSessionAt: z.string().datetime({ offset: true }),
      minutesPerDay: z.number().int().min(10).max(60) }).strict(), input);
    const { atoms } = this.studioScope(user, command.studentId, command.subject);
    if (!atoms.length) throw new BadRequestException('当前学习范围没有已发布知识点，请先确认学习进度');
    const profile = this.diagnostics.profile(user, command.studentId, command.subject);
    try {
      return buildStudioStudyPlan({ id: 'studio_plan_preview', studentId: command.studentId, subject: command.subject,
        title: command.title, goal: command.goal, targetDate: command.targetDate, firstSessionAt: command.firstSessionAt,
        minutesPerDay: command.minutesPerDay, atoms, estimates: profile.estimates,
        existingEvents: this.store.select('studioScheduleEvents', { studentId: command.studentId }).filter(event => event.status !== 'skipped') });
    } catch (error) { throw new BadRequestException(error instanceof Error ? error.message : '学习计划参数无效'); }
  }

  createStudioStudyPlan(user: InMemoryUserAccount, input: unknown) {
    const command = validate(legacyCalendarCreateSchema, { protocol:'studio-plan-command-v1', ...(input as object) });
    this.students.assertGuardian(user, command.studentId);
    const resourceId = JSON.stringify(['legacy-plan-create',command.studentId,command.subject]);
    const replay = replayLegacyCalendarCommand(this.store,this.students,user,'legacy-plan-create',resourceId,command);
    if(replay) return replay;
    const existing = this.store.find('studioActivities', { requestKey: command.requestKey, studentId: command.studentId, subject: command.subject, kind: 'plan' });
    if (existing) {
      if(existing.referenceId){const original=this.store.find('studioStudyPlans',{id:existing.referenceId});if(original)this.students.assertCanAccessStudent(user,original.studentId);}
      throw new ConflictException('旧活动没有完整原命令回执，请保留全文并从原计划核对；不能自动新建。');
    }
    const preview = this.previewStudioStudyPlan(user, {
      studentId: command.studentId,
      subject: command.subject,
      title: command.title,
      goal: command.goal,
      targetDate: command.targetDate,
      firstSessionAt: command.firstSessionAt,
      minutesPerDay: command.minutesPerDay,
    });
    if (preview.fingerprint !== command.fingerprint) throw new ConflictException('学习计划已变化，请重新预览并确认');
    if (!preview.sessions.length) throw new ConflictException('目标日期内没有可用时段，请调整首次开始或目标日期后重新预览');
    const now = new Date().toISOString(), id = this.store.nextId('studio_plan');
    const { warnings: _warnings, evidence: _evidence, ...storedPreview } = preview;
    const plan: StudioStudyPlan = { ...storedPreview, id, revision: 1, createdAt: now, updatedAt: now,
      sessions: preview.sessions.map(session => ({ ...session, calendarEventId: `${id}:${session.id}` })) };
    this.store.append('studioStudyPlans', plan);
    for (const session of plan.sessions) this.store.append('studioScheduleEvents', { id: session.calendarEventId,
      connectorId: 'studyagent', studentId: plan.studentId, subject: plan.subject, title: session.title,
      description: `${session.objective}\n完成标准：${session.successCriterion}`, startsAt: session.startsAt, endsAt: session.endsAt,
      allDay: false, externalUid: `studyagent:plan:${id}:${session.id}`, source: 'studyagent' as const,
      createdAt: now, planId: id, planSessionId: session.id, status: session.status });
    this.store.append('studioActivities', { id: this.store.nextId('studio_activity'), studentId: plan.studentId,
      subject: plan.subject, kind: 'plan', title: `创建学习计划「${plan.title}」`, detail: `${plan.sessions.length} 个任务 · 至 ${plan.targetDate}`,
      href: '/studio?view=calendar', at: now, status: 'opened', requestKey: command.requestKey, referenceId: id });
    return saveLegacyCalendarCommand(this.store,this.students,user,'legacy-plan-create',resourceId,command,plan);
  }

  updateStudioPlanSession(user: InMemoryUserAccount, planId: string, sessionId: string, input: unknown) {
    const plan = this.store.find('studioStudyPlans', { id: planId });
    if (!plan) throw new NotFoundException('学习计划不存在');
    this.students.assertCanAccessStudent(user, plan.studentId);
    const command = validate(legacyCalendarSessionSchema, { protocol:'studio-plan-session-command-v1', ...(input as object) });
    const resourceId = JSON.stringify(['legacy-plan-session',plan.id,sessionId]);
    const replay = replayLegacyCalendarCommand(this.store,this.students,user,'legacy-plan-session',resourceId,command);
    if(replay) return replay;
    const session = plan.sessions.find(row => row.id === sessionId); if (!session) throw new NotFoundException('计划任务不存在');
    const previous = this.store.find('studioActivities', { requestKey: command.requestKey, studentId: plan.studentId, subject: plan.subject, kind: 'plan', referenceId: plan.id });
    if (previous) throw new ConflictException('旧活动没有完整原任务命令回执，请保留全文并核对原计划。');
    if (plan.revision !== command.expectedRevision) throw new ConflictException('计划已更新，请刷新后再操作');
    const status = command.action === 'complete' ? 'completed' : command.action === 'skip' ? 'skipped' : 'scheduled';
    session.status = status; const event = this.store.find('studioScheduleEvents', { id: session.calendarEventId });
    if (event) event.status = status;
    if (command.action === 'complete' && !plan.sessions.some(row => row.reviewForSessionId)) {
      const nowAt = Date.now(), atom = this.store.find('knowledgeAtoms', { id: session.atomIds[0] });
      const offsets = [1, 3, 7, 14] as const;
      for (const offset of offsets) {
        const starts = new Date(nowAt + offset * 86_400_000), ends = new Date(starts.getTime() + plan.minutesPerDay * 60_000);
        const id = 'plan-review:' + session.index + ':' + offset;
        plan.sessions.push({ id, index: plan.sessions.length + 1, title: 'D+' + offset + ' 延迟复测：' + (atom?.name ?? session.atomIds[0]),
          kind: 'review', atomIds: [...session.atomIds], objective: atom?.objective ?? session.objective,
          successCriterion: '用未见过的新题独立完成，记录提示、错误步骤与迁移表现；查看原题或讲解不计为掌握。',
          startsAt: starts.toISOString(), endsAt: ends.toISOString(), status: 'scheduled',
          calendarEventId: plan.id + ':' + id, evidenceBasis: '以“' + session.title + '”实际完成时间安排 D+' + offset + '，等待独立新题证据',
          reviewForSessionId: session.id, reviewOffsetDays: offset });
      }
      for (const review of plan.sessions.filter(row => row.reviewForSessionId === session.id)) {
        this.store.append('studioScheduleEvents', { id: review.calendarEventId, connectorId: 'studyagent', studentId: plan.studentId,
          subject: plan.subject, title: review.title, description: review.objective + '\n完成标准：' + review.successCriterion,
          startsAt: review.startsAt, endsAt: review.endsAt, allDay: false,
          externalUid: 'studyagent:plan:' + plan.id + ':' + review.id, source: 'studyagent', createdAt: new Date().toISOString(),
          planId: plan.id, planSessionId: review.id, status: review.status });
      }
    }
    plan.status = plan.sessions.every(row => row.status === 'completed' || row.status === 'skipped') ? 'completed' : 'active';
    plan.revision += 1; plan.updatedAt = new Date().toISOString();
    this.store.append('studioActivities', { id: this.store.nextId('studio_activity'), studentId: plan.studentId, subject: plan.subject,
      kind: 'plan', title: `${status === 'completed' ? '完成' : status === 'skipped' ? '跳过' : '重新打开'}「${session.title}」`,
      detail: `${plan.title} · 任务 ${session.index}`, href: '/studio?view=calendar', at: new Date().toISOString(),
      status: status === 'completed' ? 'complete' : 'opened', requestKey: command.requestKey, referenceId: plan.id });
    return saveLegacyCalendarCommand(this.store,this.students,user,'legacy-plan-session',resourceId,command,plan);
  }

  previewStudioWhiteboard(user: InMemoryUserAccount, input: unknown) {
    const command = validate(z.object({ studentId: z.string().min(1).max(180), subject: z.enum(['math', 'chinese', 'english', 'chemistry']),
      prompt: z.string().trim().min(3).max(2000), atomId: z.string().min(1).max(180).optional() }).strict(), input);
    const { atoms } = this.studioScope(user, command.studentId, command.subject);
    const atom = command.atomId ? atoms.find(item => item.id === command.atomId) : atoms
      .map(item => ({ item, score: promptAtomScore(command.prompt, item.name) }))
      .sort((a, b) => b.score - a.score || Number(Boolean(b.item.teaching?.visual)) - Number(Boolean(a.item.teaching?.visual)))[0];
    if (command.atomId && !atom) throw new BadRequestException('白板只能使用当前已确认范围内的已发布知识点');
    return buildStudioWhiteboard({ id: 'studio_whiteboard_preview', studentId: command.studentId, subject: command.subject,
      prompt: command.prompt, atom: atom && ('item' in atom ? atom.score >= 2 ? atom.item : undefined : atom) });
  }

  createStudioWhiteboard(user: InMemoryUserAccount, input: unknown) {
    const command = validate(z.object({ studentId: z.string().min(1).max(180), subject: z.enum(['math', 'chinese', 'english', 'chemistry']),
      prompt: z.string().trim().min(3).max(2000), atomId: z.string().min(1).max(180).optional(),
      fingerprint: z.string().regex(/^[a-f0-9]{64}$/), requestKey: z.string().min(8).max(180) }).strict(), input);
    this.students.assertCanAccessStudent(user, command.studentId);
    const requestHash = createHash('sha256').update(JSON.stringify({ action: 'studio.whiteboard.create.v1',
      studentId: command.studentId, subject: command.subject, prompt: command.prompt, atomId: command.atomId ?? null,
      fingerprint: command.fingerprint })).digest('hex');
    const existing = this.store.find('studioActivities', { requestKey: command.requestKey });
    if (existing) {
      if (existing.kind !== 'lesson_started' || existing.actorId !== user.id || existing.studentId !== command.studentId || existing.subject !== command.subject ||
        existing.requestHash !== requestHash) throw new ConflictException('确认标识已用于其他操作或旧记录，请重新预览');
      const whiteboard = this.store.find('studioWhiteboards', { id: existing.referenceId, studentId: command.studentId, subject: command.subject });
      if (!whiteboard || whiteboard.fingerprint !== command.fingerprint) throw new ConflictException('原白板已不可用，请重新载入');
      return whiteboard;
    }
    const preview = this.previewStudioWhiteboard(user, { studentId: command.studentId, subject: command.subject,
      prompt: command.prompt, atomId: command.atomId });
    if (preview.fingerprint !== command.fingerprint) throw new ConflictException('白板内容已变化，请重新预览');
    const existingWhiteboard = this.store.select('studioWhiteboards', { studentId: command.studentId, subject: command.subject })
      .find(item => item.fingerprint === command.fingerprint);
    const whiteboard: StudioWhiteboard = existingWhiteboard ?? { ...preview, id: this.store.nextId('studio_whiteboard'), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    const activity: StudioActivity = { id: this.store.nextId('studio_activity'), studentId: command.studentId, subject: command.subject,
      kind: 'lesson_started', title: `白板视频「${whiteboard.title}」`, detail: `${whiteboard.scenes.length} 幕 · ${Math.ceil(whiteboard.durationMs / 1000)} 秒`,
      href: `/studio?whiteboard=${whiteboard.id}`, at: new Date().toISOString(), status: 'opened', requestKey: command.requestKey,
      requestHash, actorId: user.id, referenceId: whiteboard.id };
    if (!existingWhiteboard) this.store.append('studioWhiteboards', whiteboard);
    this.store.append('studioActivities', activity);
    if (!existingWhiteboard) this.events.publish('studio.whiteboard_created', { whiteboardId: whiteboard.id, studentId: command.studentId, subject: command.subject, actorId: user.id });
    return whiteboard;
  }

  async uploadStudioPdf(user: InMemoryUserAccount, file: { originalname: string; mimetype: string; size: number; buffer: Buffer } | undefined,
    input: { studentId?: string; subject?: string; requestKey?: string },session?:InMemoryAuthSession) {
    if (!file || !Buffer.isBuffer(file.buffer) || file.size <= 0) throw new BadRequestException('请选择 PDF 文件');
    if (file.size > 10 * 1024 * 1024) throw new BadRequestException('PDF 不能超过 10MB');
    if (file.mimetype !== 'application/pdf' || file.buffer.subarray(0, 5).toString('ascii') !== '%PDF-') throw new BadRequestException('只接受有效的 PDF 文件');
    const command = validate(z.object({ studentId: z.string().min(1).max(180).optional(), subject: z.enum(['math', 'chinese', 'english', 'chemistry']).optional(),
      requestKey: z.string().min(8).max(180) }).strict().refine(value => Boolean(value.studentId) === Boolean(value.subject), '档案和学科需要同时选择'), input);
    if (command.studentId) this.students.assertCanAccessStudent(user, command.studentId);
    else if (user.role === 'student') throw new BadRequestException('请从自己的学习档案上传资料');
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const originalName = uploadFilename(file.originalname);
    const requestHash = createHash('sha256').update(JSON.stringify({ studentId: command.studentId, subject: command.subject,
      sha256, filename: originalName })).digest('hex');
    const scope = command.studentId ? { studentId: command.studentId, subject: command.subject } : { studentId: null, ownerUserId: user.id };
    const requested = this.store.select('studioSourceMaterials', scope)
      .find(row => (row as StudioMaterialRecord).requestKey === command.requestKey || (row as StudioMaterialRecord).commands?.some(item=>item.key===command.requestKey)) as StudioMaterialRecord | undefined;
    if (requested) {
      const receipt=requested.commands?.find(item=>item.key===command.requestKey);
      if (requested.requestKey===command.requestKey?requested.requestHash!==requestHash:receipt?.kind!=='upload'||receipt.hash!==requestHash) throw new ConflictException('请求标识已用于不同的 PDF 上传');
      return studioMaterialView(requested);
    }
    const duplicate = this.store.select('studioSourceMaterials', scope)
      .find(row => row.sha256 === sha256);
    if (duplicate) {
      await persistStudioMaterial(this.store,sha256, file.buffer);
      const record=duplicate as StudioMaterialRecord;record.commands=[...(record.commands??[]),{key:command.requestKey,hash:requestHash,kind:'upload'}];
      return studioMaterialView(duplicate as StudioSourceMaterial & { requestKey?: string;
        requestHash?: string; pageImages?: Record<string, string> });
    }
    let parsed: Awaited<ReturnType<PDFParse['getText']>>;
    const parser = new PDFParse({ data: file.buffer });
    try {
      parsed = await parser.getText({ first: 30 });
    }
    catch { throw new BadRequestException('PDF 无法解析或文件已加密'); }
    finally { await parser.destroy().catch(() => undefined); }
    if (!parsed.total) throw new BadRequestException('PDF 没有可读取的页面');
    if (parsed.total > 30) throw new BadRequestException('PDF 最多处理 30 页；请拆分后上传');
    const pages = parsed.pages.map(page => ({ page: page.num,
      text: page.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() }))
      .filter(page => page.text.length > 20);
    await persistStudioMaterial(this.store,sha256, file.buffer);
    const now = new Date().toISOString(), id = this.store.nextId('studio_material'), taskId = this.store.nextId('task');
    const payload = { materialId: id, sha256 };
    const material: StudioMaterialRecord = { id,
      studentId: command.studentId ?? null, subject: command.subject ?? null, ownerUserId: user.id, kind: 'pdf', filename: originalName.replace(/[\\/]/g, '').slice(0, 255),
      title: originalName.replace(/\.[^.]+$/, '').replace(/[\\/]/g, '').slice(0, 180) || '课程材料',
      pageCount: parsed.total, pages, sha256, byteSize: file.size,
      ...(user.role==='student'&&session?{processingAccess:{guardianId:session.guardianId!,accessVersion:session.accessVersion!}}:{}), hasPageImages: false, status: 'queued',
      structure: { method: 'native_text', ocrPageCount: 0, tableCount: 0, formulaCount: 0, confidence: null,
        reviewRequired: true, modelAssisted: false, modelSource: null, warnings: ['等待 OCR 与结构恢复'] },
      processingTaskId: taskId, error: null, createdAt: now, updatedAt: now,
      requestKey: command.requestKey, requestHash };
    this.store.append('studioSourceMaterials', material);
    await this.store.enqueueTask({ id: taskId, kind: 'studio.material.process', ownerUserId: user.id, requestKey: command.requestKey,
      payloadHash: createHash('sha256').update(JSON.stringify(payload)).digest('hex'), payload, createdAt: now, maxAttempts: 2 });
    this.events.publish('studio.material_requested', { materialId: id, studentId: command.studentId,
      subject: command.subject, actorId: user.id });
    return studioMaterialView(material);
  }

  async studioPdfPageImage(user: InMemoryUserAccount, materialId: string, pageNumber: number) {
    const material = this.store.find('studioSourceMaterials', { id: materialId }) as (StudioSourceMaterial & {
      pageImages?: Record<string, string>; }) | undefined;
    if (!material) throw new NotFoundException('PDF 材料不存在');
    assertMaterialAccess(user, material, this.students);
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > material.pageCount) throw new BadRequestException('页码无效');
    const bytes = await readVerifiedStudioPage(material as StudioMaterialRecord,pageNumber);
    return new StreamableFile(bytes, { type: 'image/png', disposition: 'inline', length: bytes.length });
  }

  async studioPdfOriginal(user: InMemoryUserAccount, materialId: string) {
    const material = this.store.find('studioSourceMaterials', { id: materialId });
    if (!material) throw new NotFoundException('PDF 材料不存在');
    assertMaterialAccess(user, material, this.students);
    if(material.kind==='text'&&material.originalFormat!=='txt')throw new NotFoundException('这份粘贴资料以文字页保存，没有单独的原始文件');
    try {
      const format=material.originalFormat??'pdf',bytes = await readFile(studioMaterialFile(material.sha256,format));
      if(createHash('sha256').update(bytes).digest('hex')!==material.sha256)throw new Error('material_checksum_mismatch');
      return new StreamableFile(bytes, { type: format==='txt'?'text/plain; charset=utf-8':'application/pdf', length: bytes.length,
        disposition: 'attachment; filename="study-material-' + material.sha256.slice(0, 12) + '.'+format+'"' });
    } catch {
      throw new NotFoundException('原始文件不可用；已保存的文字与页级材料仍保留');
    }
  }

  reviewStudioPdfStructure(user: InMemoryUserAccount, materialId: string, input: unknown) {
    const material = this.store.find('studioSourceMaterials', { id: materialId }) as StudioMaterialRecord | undefined;
    if (!material) throw new NotFoundException('PDF 材料不存在');
    assertMaterialAccess(user, material, this.students);
    const command = validate(z.object({ expectedUpdatedAt: z.string().datetime({ offset: true }),
      requestKey: z.string().min(8).max(180) }).strict(), input);
    const previous = this.store.find('studioActivities', { requestKey: command.requestKey });
    if (previous?.referenceId === material.id) return studioMaterialView(material);
    const hash = createHash('sha256').update(command.expectedUpdatedAt).digest('hex');
    const replay = material.commands?.find(item => item.key === command.requestKey);
    if (replay) { if (replay.kind !== 'review' || replay.hash !== hash) throw new ConflictException('请求标识已使用'); return studioMaterialView(material); }
    if (!material.structure || !['ready', 'needs_review'].includes(material.status ?? 'ready'))
      throw new BadRequestException('PDF 结构尚未完成，暂时不能确认');
    if ((material.updatedAt ?? material.createdAt) !== command.expectedUpdatedAt)
      throw new ConflictException('PDF 结构已更新，请刷新后重新核对');
    const now = new Date().toISOString();
    material.structure.reviewRequired = false;
    material.structure.reviewedAt = now;
    material.status = 'ready';
    material.updatedAt = now;
    material.commands = [...(material.commands ?? []), { key: command.requestKey, hash, kind: 'review' }];
    if (material.studentId && material.subject) this.store.append('studioActivities', { id: this.store.nextId('studio_activity'), studentId: material.studentId,
      subject: material.subject, kind: 'material', title: '确认 PDF 结构「' + material.title + '」',
      detail: '已对照原页确认段落、表格与公式提取结构；本确认不代表知识内容或答案正确性。',
      href: '/studio?view=materials', at: now, status: 'complete', requestKey: command.requestKey, referenceId: material.id });
    return studioMaterialView(material);
  }

  async retryStudioPdfProcessing(user: InMemoryUserAccount, materialId: string, input: unknown,session?:InMemoryAuthSession) {
    const material = this.store.find('studioSourceMaterials', { id: materialId }) as StudioMaterialRecord | undefined;
    if (!material) throw new NotFoundException('PDF 材料不存在');
    assertMaterialAccess(user, material, this.students);
    const command = validate(z.object({ expectedUpdatedAt: z.string().datetime({ offset: true }),
      requestKey: z.string().min(8).max(180) }).strict(), input);
    const previous = this.store.find('studioActivities', { requestKey: command.requestKey });
    if (previous?.referenceId === material.id) return studioMaterialView(material,true);
    const hash = createHash('sha256').update(command.expectedUpdatedAt).digest('hex'), replay = material.commands?.find(item => item.key === command.requestKey);
    if (replay) { if (replay.kind !== 'retry' || replay.hash !== hash) throw new ConflictException('请求标识已使用'); return studioMaterialView(material,true); }
    assertStudioAssetAvailable(this.store,material.sha256);
    const modelRetry = material.status === 'needs_review' && material.structure?.modelSource === 'local_fallback' &&
      !material.structure.modelAssisted;
    const previousTask=material.processingTaskId?await this.store.tasks.get(material.processingTaskId):null;
    if(material.fileCheck?.version===materialVersion(material)&&material.fileCheck.original!=='verified')throw new ConflictException('原件未通过文件核对，请先恢复原件并重新检查');
    if(previousTask&&['queued','running','retry_wait','cancel_requested'].includes(previousTask.state))throw new ConflictException('请先等待当前处理真正停止，再重试');
    if (!['failed','cancelled'].includes(material.status??'') && !['failed','cancelled'].includes(previousTask?.state??'') && !modelRetry && !canRegenerateStudioPages(material))
      throw new ConflictException('仅处理失败、本地降级或已核对页图缺失/损坏的PDF可以重新处理');
    if ((material.updatedAt ?? material.createdAt) !== command.expectedUpdatedAt)
      throw new ConflictException('PDF 状态已更新，请刷新后重试');
    const now = new Date().toISOString(), taskId = this.store.nextId('task');
    const payload = { materialId: material.id, sha256: material.sha256 };
    await this.store.enqueueTask({ id: taskId, kind: 'studio.material.process', ownerUserId: user.id,
      requestKey: command.requestKey, payloadHash: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
      payload, createdAt: now, maxAttempts: 2 });
    material.processingAccess=user.role==='student'&&session?{guardianId:session.guardianId!,accessVersion:session.accessVersion!}:undefined;
    delete material.processingGuardianDeletionHash;
    material.status = 'queued'; material.error = null; material.processingTaskId = taskId; material.updatedAt = now;
    material.commands = [...(material.commands ?? []), { key: command.requestKey, hash, kind: 'retry' }];
    if (material.studentId && material.subject) this.store.append('studioActivities', { id: this.store.nextId('studio_activity'), studentId: material.studentId,
      subject: material.subject, kind: 'material', title: '重试 PDF 处理「' + material.title + '」',
      detail: '重新执行 OCR、表格和公式结构恢复', href: '/studio?view=materials', at: now,
      status: 'opened', requestKey: command.requestKey, referenceId: material.id });
    return studioMaterialView(material,true);
  }

  previewStudioPdfWhiteboard(user: InMemoryUserAccount, input: unknown) {
    const command = validate(z.object({ materialId: z.string().min(1).max(180), atomId: z.string().min(1).max(180).optional() }).strict(), input);
    const material = this.store.find('studioSourceMaterials', { id: command.materialId });
    if (!material) throw new NotFoundException('PDF 材料不存在');
    if (!material.studentId || !material.subject) throw new BadRequestException('私人资料请从资料课程入口生成课堂');
    this.students.assertCanAccessStudent(user, material.studentId);
    if (!['ready', 'needs_review'].includes(material.status ?? 'ready'))
      throw new BadRequestException('PDF OCR 与结构恢复尚未完成');
    const { atoms } = this.studioScope(user, material.studentId, material.subject);
    const atom = command.atomId ? atoms.find(item => item.id === command.atomId) : atoms.find(item => item.teaching) ?? atoms[0];
    if (command.atomId && !atom) throw new BadRequestException('页级白板只能使用当前范围内已发布知识点');
    try { return buildPdfWhiteboard({ id: 'studio_pdf_whiteboard_preview', material, atom }); }
    catch (error) { throw new BadRequestException(error instanceof Error ? error.message : 'PDF 白板生成失败'); }
  }

  createStudioPdfWhiteboard(user: InMemoryUserAccount, input: unknown) {
    const command = validate(z.object({ materialId: z.string().min(1).max(180), atomId: z.string().min(1).max(180).optional(),
      fingerprint: z.string().regex(/^[a-f0-9]{64}$/), requestKey: z.string().min(8).max(180) }).strict(), input);
    const material = this.store.find('studioSourceMaterials', { id: command.materialId });
    if (!material) throw new NotFoundException('PDF 材料不存在');
    if (!material.studentId || !material.subject) throw new BadRequestException('私人资料请从资料课程入口生成课堂');
    this.students.assertCanAccessStudent(user, material.studentId);
    const requestHash = createHash('sha256').update(JSON.stringify({ action: 'studio.pdf-whiteboard.create.v1',
      materialId: command.materialId, atomId: command.atomId ?? null, fingerprint: command.fingerprint })).digest('hex');
    const replay = this.store.find('studioActivities', { requestKey: command.requestKey });
    if (replay) {
      if (replay.kind !== 'lesson_started' || replay.actorId !== user.id || replay.studentId !== material.studentId ||
        replay.subject !== material.subject || replay.requestHash !== requestHash) throw new ConflictException('确认标识已用于其他操作或旧记录，请重新预览');
      const board = this.store.find('studioWhiteboards', { id: replay.referenceId, studentId: material.studentId, sourceMaterialId: material.id });
      if (!board || board.fingerprint !== command.fingerprint) throw new ConflictException('原白板已不可用，请重新载入');
      return board;
    }
    const existing = this.store.find('studioWhiteboards', { studentId: material.studentId, sourceMaterialId: material.id });
    const preview = this.previewStudioPdfWhiteboard(user, { materialId: command.materialId, atomId: command.atomId });
    if (preview.fingerprint !== command.fingerprint) throw new ConflictException('页级白板已变化，请重新预览');
    const board: StudioWhiteboard = existing?.fingerprint === command.fingerprint ? existing : { ...preview, id: this.store.nextId('studio_whiteboard'),
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    if (board !== existing) this.store.append('studioWhiteboards', board);
    this.store.append('studioActivities', { id: this.store.nextId('studio_activity'), studentId: material.studentId,
      subject: material.subject, kind: 'lesson_started', title: `页级白板「${board.title}」`,
      detail: `${material.pageCount} 页材料 · ${board.scenes.length} 幕`, href: `/studio?whiteboard=${board.id}`,
      at: new Date().toISOString(), status: 'opened', requestKey: command.requestKey, requestHash, actorId: user.id, referenceId: board.id });
    return board;
  }

  previewStudioLearningPack(user: InMemoryUserAccount, input: unknown): StudioLearningPackPreview {
    const command = validate(z.object({ studentId: z.string().min(1).max(180), subject: z.enum(['math', 'chinese', 'english', 'chemistry']),
      title: z.string().trim().min(3).max(180).optional(), focusAtomIds: z.array(z.string().min(1).max(180)).min(1).max(4).optional(),
      sourceMaterialId: z.string().min(1).max(180).optional() }).strict(), input);
    const { atoms } = this.studioScope(user, command.studentId, command.subject);
    const profile = this.diagnostics.profile(user, command.studentId, command.subject);
    const material = command.sourceMaterialId ? this.store.find('studioSourceMaterials', { id: command.sourceMaterialId }) : undefined;
    if (command.sourceMaterialId && (!material || material.studentId !== command.studentId || material.subject !== command.subject))
      throw new NotFoundException('PDF 材料不存在或不属于当前学习档案');
    if (material && !['ready', 'needs_review'].includes(material.status ?? 'ready'))
      throw new BadRequestException('PDF OCR 与结构恢复尚未完成，暂时不能用作学案来源');
    if (command.focusAtomIds?.some(id => !atoms.some(atom => atom.id === id)))
      throw new BadRequestException('个性化学案只能使用当前确认范围内的知识点');
    try {
      return buildStudioLearningPack({ id: 'studio_pack_preview', studentId: command.studentId, subject: command.subject,
        title: command.title, atoms, estimates: profile.estimates, focusAtomIds: command.focusAtomIds, material });
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : '个性化学案生成失败');
    }
  }

  createStudioLearningPack(user: InMemoryUserAccount, input: unknown) {
    const command = validate(z.object({ studentId: z.string().min(1).max(180), subject: z.enum(['math', 'chinese', 'english', 'chemistry']),
      title: z.string().trim().min(3).max(180).optional(), focusAtomIds: z.array(z.string().min(1).max(180)).min(1).max(4).optional(),
      sourceMaterialId: z.string().min(1).max(180).optional(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
      requestKey: z.string().min(8).max(180) }).strict(), input);
    this.students.assertCanAccessStudent(user, command.studentId);
    const previous = this.store.find('studioActivities', { requestKey: command.requestKey });
    if (previous?.referenceId) {
      const saved = this.store.find('studioLearningPacks', { id: previous.referenceId });
      if (saved) return saved;
    }
    const preview = this.previewStudioLearningPack(user, { studentId: command.studentId, subject: command.subject,
      title: command.title, focusAtomIds: command.focusAtomIds, sourceMaterialId: command.sourceMaterialId });
    if (preview.fingerprint !== command.fingerprint) throw new ConflictException('个性化学案内容已变化，请重新预览');
    const existing = this.store.select('studioLearningPacks', { studentId: command.studentId, subject: command.subject })
      .find(row => row.fingerprint === command.fingerprint);
    if (existing) return existing;
    const now = new Date().toISOString(), { warnings: _warnings, ...stored } = preview;
    const pack: StudioLearningPack = { ...stored, id: this.store.nextId('studio_pack'), createdAt: now, updatedAt: now };
    this.store.append('studioLearningPacks', pack);
    this.store.append('studioActivities', { id: this.store.nextId('studio_activity'), studentId: pack.studentId,
      subject: pack.subject, kind: 'material', title: '生成个性化学案「' + pack.title + '」',
      detail: pack.sections.length + ' 个学习段落 · ' + pack.flashcards.length + ' 张闪卡',
      href: '/studio?view=materials&tab=packs', at: now, status: 'opened', requestKey: command.requestKey, referenceId: pack.id });
    return pack;
  }

  async studioWhiteboardNarration(user: InMemoryUserAccount, id: string, sceneId: string, input: unknown, session: InMemoryAuthSession, signal: AbortSignal) {
    if (signal.aborted) throw new BadRequestException('白板朗读已停止');
    const initial = await this.store.transaction(() => studioWhiteboardNarrationContext(this.store, this.students, user, id, session));
    const whiteboard = initial.whiteboard;
    const scene = whiteboard.scenes.find(item => item.id === sceneId);
    if (!scene) throw new NotFoundException('白板场景不存在');
    const command = validate(z.object({ voice: z.string().min(1).max(120).optional(),
      presentationVersion: z.literal(WHITEBOARD_SPEECH_VERSION).optional(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
      unitId: z.string().min(1).max(900).optional() }).strict().refine(value =>
      [value.presentationVersion, value.fingerprint, value.unitId].every(value => value === undefined) ||
      [value.presentationVersion, value.fingerprint, value.unitId].every(value => value !== undefined), '逐句旁白需要完整的呈现身份'), input ?? {});
    const unit = command.unitId ? whiteboardPresentation(whiteboard).units.find(item => item.sceneId === sceneId && item.id === command.unitId) : undefined;
    if (command.unitId && (command.fingerprint !== whiteboard.fingerprint || !unit)) throw new ConflictException('旁白与当前冻结白板不一致，请重新载入');
    const audio = await this.speech.synthesize(unit?.text ?? scene.narration, command.voice, signal);
    if (signal.aborted) throw new BadRequestException('白板朗读已停止');
    await this.store.transaction(() => {
      const current = studioWhiteboardNarrationContext(this.store, this.students, user, id, session);
      if (current.definitionHash !== initial.definitionHash || current.authorityHash !== initial.authorityHash)
        throw new ConflictException('原白板内容或授权已变化，请重新打开');
    });
    return { file: new StreamableFile(audio.content, { type: audio.contentType, disposition: 'inline', length: audio.content.length }),
      identity: unit ? { version: WHITEBOARD_SPEECH_VERSION, fingerprint: whiteboard.fingerprint, unitId: unit.id } : null };
  }

  previewStudioCourse(user: InMemoryUserAccount, input: unknown) {
    const command = validate(studioCourseDraftSchema, input);
    const { scope, atoms } = this.studioScope(user, command.studentId, command.subject);
    const issue = studioCourseRequestIssue(command.title, command.subject, scope.grade);
    if (issue) throw new BadRequestException(issue);
    const focusAtomIds = [...new Set(command.focusAtomIds?.length ? command.focusAtomIds : atoms.map(atom => atom.id))];
    const allowed = new Set(atoms.map(atom => atom.id));
    if (!focusAtomIds.length) throw new BadRequestException('当前学习范围没有可生成课程的知识点，请先确认学习进度');
    if (focusAtomIds.length > 30) throw new BadRequestException('请为这一门课程选择不超过30个知识点，其余内容可以另建课程');
    if (focusAtomIds.some(id => !allowed.has(id))) throw new BadRequestException('只能使用当前已确认学习范围内发布的知识点');
    const course = buildStudioCourse({ id: 'studio_preview', studentId: command.studentId, subject: command.subject, scope, atoms,
      focusAtomIds, title: command.title, objective: command.objective, minutesPerSession: command.minutesPerSession });
    return { ...course, canCreate: course.units.length > 0,
      warnings: [...(scope.mappingSnapshots?.length ? [] : ['当前范围没有已审核课时映射，课程只依据知识原子组织。']),
        ...(atoms.some(atom => focusAtomIds.includes(atom.id) && atom.teaching?.reviewStatus !== 'approved') ? ['部分所选知识点尚无已审核教学卡，只提供已有测量入口，不能进入已审核课堂。'] : []),
        '项目与单元核查当前连接既有独立评测；专用项目产物与单元量规仍需完善。'] };
  }

  createStudioCourse(user: InMemoryUserAccount, input: unknown) {
    const command = validate(studioCourseCreateSchema, input);
    this.students.assertCanAccessStudent(user, command.studentId);
    const { requestKey, ...draftAndFingerprint } = command;
    const requestHash = createHash('sha256').update(JSON.stringify(draftAndFingerprint)).digest('hex');
    const replay = this.store.find('studioActivities', { requestKey });
    if (replay) {
      if (replay.kind !== 'course_created' || replay.actorId !== user.id || replay.studentId !== command.studentId || replay.subject !== command.subject || replay.requestHash !== requestHash)
        throw new ConflictException('确认标识已用于其他课程或操作，请重新预览');
      try{return originalCourseForActivity(this.store,replay);}catch{throw new ConflictException('原课程版本已不可用，请保留原请求并重新核对');}
    }
    const { previewFingerprint, ...draft } = draftAndFingerprint;
    const { canCreate, warnings: _warnings, ...preview } = this.previewStudioCourse(user, draft);
    if (!canCreate || preview.fingerprint !== previewFingerprint) throw new ConflictException('课程蓝图已变化，请重新预览并确认');
    const existing = this.store.select('studioCourses', { studentId: command.studentId, subject: command.subject }).find(item => item.fingerprint === preview.fingerprint);
    const course: StudioCourse = existing ?? { ...preview, id: this.store.nextId('studio_course'), status: 'active' };
    course.status = 'active';
    const activity: StudioActivity = { id: this.store.nextId('studio_activity'), studentId: command.studentId, subject: command.subject,
      kind: 'course_created', title: `${existing ? '恢复已有课程' : '创建课程'}「${course.title}」`, detail: `${course.units.length} 个单元 · ${course.focusAtomIds.length} 个知识目标`, href: `/studio?course=${course.id}`,
      at: new Date().toISOString(), status: 'opened', requestKey, requestHash, actorId: user.id, referenceId: course.id,courseFingerprint:course.fingerprint,courseRevision:courseContentRevision(course) };
    if (!existing) this.store.append('studioCourses', course);
    this.store.append('studioActivities', activity);
    if (!existing) this.events.publish('studio.course_created', { courseId: course.id, studentId: command.studentId, subject: command.subject, actorId: user.id });
    return course;
  }

  startStudioLesson(user: InMemoryUserAccount, courseId: string, lessonId: string, input: unknown) {
    const course = this.store.find('studioCourses', { id: courseId });
    if (!course) throw new NotFoundException('课程不存在');
    this.students.assertCanAccessStudent(user, course.studentId);
    const command = validate(z.object({ requestKey: z.string().min(8).max(180) }).strict(), input);
    const existing = this.store.find('studioActivities', { requestKey: command.requestKey });
    if (existing) return { course, activity: existing };
    const lesson = course.units.flatMap(unit => unit.lessons).find(item => item.id === lessonId);
    if (!lesson) throw new NotFoundException('课程活动不存在');
    lesson.state = lesson.kind === 'exam' ? 'attempted' : 'attempted'; course.updatedAt = new Date().toISOString();
    const activity: StudioActivity = { id: this.store.nextId('studio_activity'), studentId: course.studentId, subject: course.subject,
      kind: 'lesson_started', title: lesson.title, detail: `${course.title} · ${({ learn: '学习', practice: '练习', project: '项目', exam: '核查' } as const)[lesson.kind]}`,
      href: lesson.href, at: new Date().toISOString(), status: 'opened', requestKey: command.requestKey };
    this.store.append('studioActivities', activity);
    return { course, activity };
  }

  private studioScope(user: InMemoryUserAccount, studentId: string, subject: Subject) {
    this.students.assertCanAccessStudent(user, studentId);
    const scope = this.diagnostics.profile(user, studentId, subject).scope;
    if (!scope) throw new BadRequestException('请先确认孩子的年级、教材和已学范围');
    const learned = new Set(scope.learnedAtomIds);
    const atoms = this.store.inspect('knowledgeAtoms').filter(atom => atom.status === 'published' && atom.subject === subject && learned.has(atom.id));
    return { scope, atoms };
  }

  memory(user: InMemoryUserAccount, studentId: string, subject: Subject): LearningMemory {
    this.students.assertCanAccessStudent(user, studentId);
    const student = this.store.find('students', { id: studentId });
    if (!student) throw new NotFoundException('学生档案不存在');
    const profile = this.diagnostics.profile(user, studentId, subject);
    const today = this.today(user, studentId, subject);
    const learned = new Set(profile.scope?.learnedAtomIds ?? []);
    const estimates = profile.estimates.filter(estimate => learned.has(estimate.atomId));
    const sessions = this.diagnostics.listSessions(user, studentId, subject);
    const latestSession = sessions.find(session => session.status === 'completed') ?? null;
    const dueReviews = today.reviews.filter(review => review.due && review.status !== 'completed');
    const incomplete = today.incompleteAssessments[0] ?? null;
    const openHypotheses = profile.hypotheses.filter(hypothesis => !['resolved', 'contradicted', 'withdrawn'].includes(hypothesis.status));
    const unknowns = estimates.filter(estimate => ['unknown', 'insufficient'].includes(estimate.status)).slice(0, 12).map(estimate => ({
      atomId: estimate.atomId, atomName: estimate.atomName, status: estimate.status,
      reason: estimate.status === 'unknown' ? '尚无本题知识点的独立有效证据' : '已有证据，但样本或题族仍不足以形成稳定判断',
    }));
    const facts = [
      profile.scope ? { id: `scope:${profile.scope.studentId}:${profile.scope.subject}`, kind: 'scope',
        text: `${profile.scope.grade}年级${profile.scope.term === 'upper' ? '上' : '下'}学期，已确认${learned.size}个已学知识点，教材范围为${profile.scope.textbookVersion}`,
        provenance: `learningScope:${profile.scope.confirmedAt}` } : null,
      today.plan ? { id: `plan:${today.plan.id}:v${today.plan.revision ?? 1}`, kind: 'plan',
        text: `指导计划${today.plan.status === 'active' ? '正在执行' : today.plan.status === 'proposed' ? '等待确认' : '已暂停'}，每天${today.plan.minutesPerDay}分钟`,
        provenance: `diagnosticPlan:${today.plan.id}:v${today.plan.revision ?? 1}` } : null,
      latestSession ? { id: `assessment:${latestSession.id}`, kind: 'assessment',
        text: `最近一次完成评测在${latestSession.completedAt?.slice(0, 10) ?? '未记录日期'}，覆盖${latestSession.totalCount}道题`,
        provenance: `diagnosticSession:${latestSession.id}` } : null,
      today.reviews.length ? { id: `reviews:${today.plan?.id ?? 'planless'}:${today.reviews.length}`, kind: 'review',
        text: `已安排${today.reviews.length}组间隔复测，其中${dueReviews.length}组当前到期`,
        provenance: `reviewQueue:${today.plan?.id ?? 'unbound'}` } : null,
    ].filter((fact): fact is NonNullable<typeof fact> => Boolean(fact));
    const feed: LearningMemory['feed'] = [];
    if (dueReviews.length) feed.push({ id: `due:${today.plan?.id ?? 'unbound'}`, kind: 'review', priority: 100,
      title: `${dueReviews.length}组复测到期`, reason: '到期的独立新题或延迟复测优先于继续追加训练。', target: 'today' });
    if (today.awaitingConfirmation) feed.push({ id: `confirm:${today.awaitingConfirmation.id}`, kind: 'plan_confirmation', priority: 90,
      title: '核对并确认指导计划', reason: '计划已依据当前评测生成，需要家长或教师确认后才会生效。', target: 'plan', planId: today.awaitingConfirmation.id });
    if (incomplete) feed.push({ id: `resume:${incomplete.id}`, kind: 'assessment', priority: 80,
      title: `继续上次保存的评测 ${incomplete.answeredCount}/${incomplete.totalCount}`, reason: '原范围、题组和草稿均已保存，完成后才能形成当前报告。',
      target: 'assessment', sessionId: incomplete.id });
    if (today.plan?.status === 'active') {
      const pending = today.activities.filter(activity => activity.status === 'pending');
      if (pending.length) feed.push({ id: `today:${today.plan.id}:${studyDay()}`, kind: 'activity', priority: 70,
        title: `今天还有${pending.length}个指导活动`, reason: '从计划中的具体活动和当前知识点继续，不用重新选择范围。', target: 'today', planId: today.plan.id });
    }
    if (!profile.scope) feed.push({ id: `scope:${studentId}:${subject}`, kind: 'scope', priority: 60,
      title: '先确认当前学习进度', reason: '没有可核对的年级、教材和已学范围时，系统不会把未学内容当作薄弱项。', target: 'scope' });
    else if (unknowns.length) feed.push({ id: `unknown:${subject}:${unknowns.length}`, kind: 'evidence', priority: 50,
      title: `${unknowns.length}个已学点仍需补充证据`, reason: '未知或样本不足不是低能力；下一组评测会优先补齐可用的独立题族。', target: 'assessment' });
    feed.sort((a, b) => b.priority - a.priority);
    const revision = createHash('sha256').update(JSON.stringify({ scope: profile.scope, facts,
      estimates: estimates.map(({ atomId, status, scoredCount, independentFamilies }) => ({ atomId, status, scoredCount, independentFamilies })),
      hypotheses: openHypotheses.map(({ id, status, ruleVersion, updatedAt }) => ({ id, status, ruleVersion, updatedAt })), feed })).digest('hex');
    return { generatedAt: new Date().toISOString(), revision, student: { id: student.id, nickname: student.nickname, grade: student.grade,
      preferredSessionMinutes: student.preferredSessionMinutes }, subject, consent: 'derived_evidence_only',
      summary: profile.scope ? `${profile.scope.grade}年级${profile.scope.term === 'upper' ? '上' : '下'}学期，已确认${learned.size}个已学点；${unknowns.length}个点仍待证据，${openHypotheses.length}个原因假设待验证。` :
        '尚未确认该学科学习范围，当前没有可用于个性化指导的学习记忆。', facts, unknowns, openHypotheses: openHypotheses.slice(0, 8).map(hypothesis => ({
          id: hypothesis.id, title: hypothesis.title, status: hypothesis.status, observation: hypothesis.observation,
          explanation: hypothesis.explanation, nextAction: hypothesis.nextAction })), feed };
  }

  today(user: InMemoryUserAccount, studentId: string, subject: Subject,
    sessions?: ReturnType<DiagnosticsService['listSessions']>) {
    this.students.assertCanAccessStudent(user, studentId);
    const day = studyDay();
    const plans = this.guidance.list(user, studentId, subject), plan = plans.find((item) => item.status === 'active');
    const definitions = plan ? this.store.find('diagnosticSessions', { id: plan.baselineSessionId })?.atomSnapshots : undefined;
    const reviews = this.guidance.reviews(user, studentId, subject);
    return { studentId, subject, day, plan: plan ?? null, awaitingConfirmation: plans.find((item) => item.status === 'proposed') ?? null,
      activities: (plan?.actions ?? []).map((action) => {
        const session = this.store.find('practiceSessions',{planId:plan?.id,actionId:action.id,day});
        return { ...action, atomName: definitions?.find(atom => atom.id === action.atomId)?.name ?? action.atomId,
          status: session?.status ?? 'pending', sessionId: session?.id ?? null };
      }), reviews, incompleteAssessments: (sessions ?? this.diagnostics.listSessions(user, studentId, subject)).filter((item) => ['in_progress', 'paused'].includes(item.status)),
      notice: '训练可以看提示、订正与重试。训练完成不直接证明掌握，之后用独立新题和间隔复测验证。' };
  }
  start(user: InMemoryUserAccount, planId: string, actionId: string) {
    const plan = this.store.find('diagnosticPlans', { id: planId });
    if (!plan) throw new NotFoundException('计划不存在');
    this.students.assertCanAccessStudent(user, plan.studentId);
    if(plan.controlledBasis&&(!this.store.find('users',{id:user.id,role:'student',status:'active'})||!this.store.find('students',{id:plan.studentId,userId:user.id})||user.role!=='student'))throw new ForbiddenException('条件指导请由这个档案的孩子本人开始，家长可核对原计划与进度。');
    if (plan.status !== 'active') throw new BadRequestException('请先确认并启用指导计划');
    const action = plan.actions.find((item) => item.id === actionId);
    if (!action) throw new NotFoundException('活动不属于当前计划');
    const day = studyDay(), existing = this.store.find('practiceSessions', { planId: planId, actionId: actionId, day: day });
    if (existing) return this.view(user, existing.id);
    if (this.guidance.get(user, planId).impact.needsReview) throw new ConflictException('评测依据已修订，请由家长先核对指导计划');
    const baseline = this.diagnostics.requireSession(user, plan.baselineSessionId);
    const allowed = new Set([...baseline.scopeSnapshot.learnedAtomIds, ...baseline.coverage.map((item) => item.atomId)]);
    if (!allowed.has(action.atomId)) throw new BadRequestException('活动超出计划确认时的学习范围');
    const used = new Set([...this.store.select('practiceSessions', { studentId: plan.studentId }).flatMap((item) => item.questionIds),
      ...this.store.select('diagnosticResponses', { studentId: plan.studentId }).map((item) => item.questionId)]);
    const mappings = eligibleMeasurements(this.store, [action.atomId]);
    const rank = (id: string) => createHash('sha256').update(`${day}:${actionId}:${id}`).digest('hex');
    mappings.sort((a, b) => Number(used.has(a.questionId)) - Number(used.has(b.questionId)) || rank(a.id).localeCompare(rank(b.id)));
    const ids: string[] = []; let seconds = 0;
    for (const item of mappings) if (!ids.includes(item.questionId) && ids.length < 5 && seconds + item.expectedSeconds <= action.minutes * 60 &&
      item.questionVersion === (this.store.find('questionDocuments', { questionId: item.questionId })?.version ?? 1)) {
      ids.push(item.questionId); seconds += item.expectedSeconds;
    }
    if (!ids.length) throw new BadRequestException('此活动暂缺审核通过的练习题，请在教研覆盖中补充');
    const session: PracticeSession = { id: this.store.nextId('practice'), studentId: plan.studentId, subject: plan.subject, planId, actionId,
      ...(plan.controlledBasis?{controlledGuidanceOrigin:{actorId:user.id,planId,planRevision:plan.revision??1,basisFingerprint:retentionDigest(plan.controlledBasis)}}:{}),
      atomId: action.atomId, day, status: 'in_progress', questionIds: ids,
      actionSnapshot: structuredClone(action), planRevision: plan.revision ?? 1, snapshotOrigin: 'started',
      atomSnapshot: baseline.atomSnapshots?.find(atom => atom.id === action.atomId), sourceAssessmentId: baseline.id,
      snapshots: ids.map((id) => {
        const question = this.store.find('questions', { id: id })!, payload = this.workspace.buildRenderPayload(id);
        return structuredClone({ id, stem: question.stem, answer: question.answer, analysis: question.analysis,
          document: payload.document, answerSchema: payload.answerSchema, renderPayload: payload, questionType: question.type });
      }), createdAt: new Date().toISOString(), completedAt: null };
    if(session.atomSnapshot)session.retentionProtocol='teaching-retention-v1';this.store.append('practiceSessions', session);
    this.retention.capturePractice(session,['practice:'+session.id+':opened']);
    this.events.publish('learning.practice_started', { studentId: plan.studentId, sessionId: session.id, planId, actionId, day });
    return this.view(user, session.id);
  }
  private requireSession(user: InMemoryUserAccount, id: string) {
    const session = this.store.find('practiceSessions', { id: id });
    if (!session) throw new NotFoundException('训练不存在');
    this.students.assertCanAccessStudent(user, session.studentId); return session;
  }
  view(user: InMemoryUserAccount, id: string, auth?: InMemoryAuthSession) {
    const session = this.requireSession(user, id), attempts = this.orderedPracticeAttempts(session).map((item) => this.effectiveAttempt(item));
    const plan = session.planId ? this.store.find('diagnosticPlans', { id: session.planId }) : undefined, action = session.actionSnapshot ?? plan?.actions.find((item) => item.id === session.actionId);
    const latest = session.questionIds.map((questionId) => [...attempts].reverse().find((item) => item.questionId === questionId));
    return { id, studentId: session.studentId, subject: session.subject, atomId: session.atomId, planId: session.planId,
      actionId: session.actionId, day: session.day, status: session.status, action, completedAt: session.completedAt,
      planRevision: session.planRevision ?? 1, currentPlanRevision: session.origin === 'notebook' || session.origin === 'assistant_artifact' ? session.planRevision ?? 1 : plan?.revision ?? 1,
      snapshotOrigin: session.snapshotOrigin ?? 'legacy_capture',
      ...(session.controlledGuidanceOrigin?{controlledGuidance:true}:{}),
      ...(session.controlledGuidanceOrigin&&plan?{controlledGuidanceNeedsReview:this.guidance.get(user,plan.id).impact.needsReview}:{}),
      origin: session.origin ?? 'guidance', notebookEntryId: session.notebookEntryId ?? null,
      ...(session.origin === 'assistant_artifact' ? { assistantAssignmentId: session.assistantAssignmentId, sourceGroupId: session.sourceGroupId,
        ...assignmentStateView(this.store, assistantPracticeSessionRelation(this.store, session).assignment),
        answerProtocol: ASSISTANT_PRACTICE_ANSWER_PROTOCOL, requiresLearnerExplanation: true, isTeachingOnly: true, formalEvidenceCreated: false,
        completionFingerprint: assistantPracticeCompletionFingerprint(session, attempts),
        writable: this.assistantPracticeCanWrite(user, session, auth),
        helpHistory: structuredClone(assistantPracticeSessionRelation(this.store, session).start.commands.filter(item => item.kind !== 'complete').map(({ kind, questionId, providedAt, sequence }) => ({ kind, questionId, providedAt, sequence }))) } : {}),
      questions: session.questionIds.map((questionId, index) => ({ id: questionId, attempted: Boolean(latest[index]),
        latest: latest[index] ? this.publicAttempt(latest[index]!) : null, attempts: attempts.filter((item) => item.questionId === questionId).length,
        ...(session.origin === 'assistant_artifact' ? { attemptHistory: attempts.filter(item => item.questionId === questionId).map(item => this.publicAttempt(item)) } : {}) })),
      summary: { attempted: latest.filter(Boolean).length, total: session.questionIds.length,
        answered: latest.filter((item) => item?.disposition === 'answered').length,
        skipped: latest.filter((item) => item?.disposition === 'skip').length,
        teachingFirstPass: session.origin === 'assistant_artifact' ? session.questionIds.filter(questionId => attempts.find(item => item.questionId === questionId)?.correct).length : 0,
        assistedQuestions: session.origin === 'assistant_artifact' ? session.questionIds.filter(questionId => { const first = attempts.find(item => item.questionId === questionId); return first && (first.hintLevel > 0 || first.solutionExposedBefore); }).length : 0,
        independentFirstPass: session.origin === 'assistant_artifact' ? 0 : session.questionIds.filter((questionId) => {
          const first = attempts.find((item) => item.questionId === questionId); return first?.correct && !first.hintLevel && !first.solutionExposedBefore;
        }).length, pendingReview: latest.filter((item) => item?.status === 'pending_review').length } };
  }
  render(user: InMemoryUserAccount, id: string, questionId: string, auth?: InMemoryAuthSession) {
    const session = this.requireSession(user, id), snapshot = session.snapshots.find((item) => item.id === questionId);
    if (!snapshot) throw new NotFoundException('题目不属于当前训练');
    const payload = structuredClone(snapshot.renderPayload) as QuestionRenderPayload;
    payload.answerSchema.gradingConfig = {}; payload.source.sourcePathOrUrl = ''; payload.source.notes = null; payload.source.importJobId = null;
    payload.inputAvailability = { supported: mediaModeAvailable(payload.answerSchema.mode), reason: mediaModeAvailable(payload.answerSchema.mode) ? '' : '本次音频作答暂时不可用，请先跳过并反馈给老师。' };
    const attempt = this.orderedPracticeAttempts(session, questionId).at(-1);
    const row = session.drafts?.[questionId], draftState = this.practiceDraftState(session, questionId, user.id, auth);
    return { payload, feedback: attempt ? this.feedback(session, attempt) : null,
      draft: row && (row.protocol !== 'answer-draft-v2' || row.draftAttempt === draftState.attempt) ? { answer: row.answer, savedAt: row.savedAt, ...(session.origin === 'assistant_artifact' ? { learnerExplanation: row.learnerExplanation ?? '' } : {}) } : null, draftState,
      ...(session.origin === 'assistant_artifact' ? { answerProtocol: ASSISTANT_PRACTICE_ANSWER_PROTOCOL, isTeachingOnly: true, formalEvidenceCreated: false } : {}) };
  }
  private practiceDraftState(session: PracticeSession, questionId: string, actorId: string, auth?: InMemoryAuthSession) {
    const snapshot = session.snapshots.find(item => item.id === questionId)!, schema = snapshot.answerSchema as QuestionAnswerSchema;
    const count = this.store.select('practiceAttempts', { sessionId: session.id, questionId }).length;
    const baseHash = answerIdentity(['practice', session.id, questionId, snapshot.document, schema.mode, schema.responseShape, schema.options, count]);
    const active = session.origin === 'assistant_artifact' ? this.assistantPracticeCanWrite(this.store.find('users', { id: actorId }), session, auth)
      : session.status === 'in_progress' && (session.origin === 'notebook' || !!this.store.find('diagnosticPlans', { id: session.planId, status: 'active' }));
    return answerDraftState(session.drafts?.[questionId], baseHash, count, active && count < 5, count > 0, actorId);
  }
  private orderedPracticeAttempts(session: PracticeSession, questionId?: string) {
    const attempts = this.store.select('practiceAttempts', { sessionId: session.id, ...(questionId ? { questionId } : {}) });
    // Native storage row order is unrelated to the child's first response or correction sequence.
    return session.origin === 'assistant_artifact' ? attempts.sort((a, b) => a.attempt - b.attempt) : attempts;
  }
  draft(user: InMemoryUserAccount, id: string, questionId: string, input: unknown, auth?: InMemoryAuthSession) {
    const session = this.requireSession(user, id);
    if (session.origin === 'assistant_artifact') return this.assistantPracticeDraft(user, session, questionId, input, auth);
    this.assertActive(session, user, auth);
    if (!session.questionIds.includes(questionId)) throw new NotFoundException('题目不属于当前训练');
    const command = validate(answerDraftSaveSchema, input), { answer } = command;
    const snapshot = session.snapshots.find(item => item.id === questionId)!;
    const issue = answerProtocolIssue(snapshot.answerSchema as QuestionAnswerSchema, answer, true); if (issue) throw new BadRequestException(issue);
    this.media.assertAnswer(user, { kind: 'practice', sessionId: id, itemId: questionId }, answer, true, auth);
    const state = this.practiceDraftState(session, questionId, user.id, auth);
    if (!state.editable) throw new BadRequestException('本题不能继续保存，请保留作答并用新题验证');
    const upgraded = session.drafts?.[questionId]?.protocol === 'answer-draft-v2' || this.store.select('practiceAttempts', { sessionId: id, questionId }).some(row => !!row.requestHash);
    if (upgraded && !('protocol' in command)) throw new ConflictException('这份作答已升级，请刷新后再继续订正');
    const prepared = prepareAnswerDraft(session.drafts?.[questionId], state, command, user.id);
    if (prepared.metadata) { session.drafts ??= {}; session.drafts[questionId] = { answer, savedAt: prepared.receipt.savedAt, ...prepared.metadata }; }
    return prepared.receipt;
  }
  private assistantPracticeCanWrite(user: InMemoryUserAccount | undefined, session: PracticeSession, auth?: InMemoryAuthSession) {
    try { if (!user) return false; assertAssistantPracticeWriter(this.store, this.students, user, session, auth); return true; } catch { return false; }
  }
  private assistantPracticeDraft(user: InMemoryUserAccount, session: PracticeSession, questionId: string, input: unknown, auth?: InMemoryAuthSession) {
    assertAssistantPracticeWriter(this.store, this.students, user, session, auth, false);
    const command = validate(assistantPracticeLearnerDraftSchema, input), snapshot = session.snapshots.find(item => item.id === questionId);
    if (!snapshot) throw new NotFoundException('题目不属于当前教学训练');
    const envelope = { answer: command.answer, learnerExplanation: command.learnerExplanation }, row = session.drafts?.[questionId];
    if (row?.draftCommands?.some(item => item.actorId === user.id && item.key === command.requestKey)) {
      // The original hash binds the complete old answer/reason/fence. Only its
      // acknowledgement may replay after withdrawal or a later answer.
      const current = this.practiceDraftState(session, questionId, user.id, auth);
      return prepareAnswerDraft(row, { ...current, baseHash: command.baseHash, attempt: command.attempt },
        { ...command, protocol: 'answer-draft-v2', answer: envelope }, user.id).receipt;
    }
    assertAssistantPracticeWriter(this.store, this.students, user, session, auth);
    const issue = answerProtocolIssue(snapshot.answerSchema as QuestionAnswerSchema, command.answer, true); if (issue) throw new BadRequestException(issue);
    this.media.assertAnswer(user, { kind: 'practice', sessionId: session.id, itemId: questionId }, command.answer, true, auth);
    const state = this.practiceDraftState(session, questionId, user.id, auth);
    if (!state.editable) throw new ConflictException('本题不能继续保存，请保留答案和理由并核对当前训练');
    const prepared = prepareAnswerDraft(session.drafts?.[questionId], state, { ...command, protocol: 'answer-draft-v2', answer: envelope }, user.id);
    if (prepared.metadata) {
      session.drafts ??= {};
      session.drafts[questionId] = { answer: structuredClone(command.answer), learnerExplanation: command.learnerExplanation, savedAt: prepared.receipt.savedAt, ...prepared.metadata };
    }
    return prepared.receipt;
  }
  private assistantPracticeRecordCommand(start: AssistantPracticeGroupStartRecord, kind: AssistantPracticeLearnerCommand['kind'], actorId: string,
    questionId: string | null, input: AssistantPracticeLearnerCommand['input'], key: string, receipt: Record<string, unknown>, providedAt = new Date().toISOString()) {
    if (start.commands.length >= 128) throw new ConflictException('本组原操作回执已满，请保留输入和原记录后核对新的教学安排');
    start.commands.push({ kind, actorId, questionId, input: structuredClone(input), key, receipt: structuredClone(receipt), providedAt,
      requestHash: assistantPracticeCommandHash(start.id, actorId, kind, questionId, input), sequence: start.commands.length + 1 });
    assertAssistantPracticeGroupStart(start); return structuredClone(receipt);
  }
  assistantPracticeHelp(user: InMemoryUserAccount, id: string, questionId: string, value: unknown, auth?: InMemoryAuthSession): Record<string, unknown> {
    const session = this.requireSession(user, id), { start, group } = assertAssistantPracticeWriter(this.store, this.students, user, session, auth, false);
    const command = validate(assistantPracticeHelpSchema, value), requestHash = assistantPracticeCommandHash(start.id, user.id, command.kind, questionId, command);
    const original = start.commands.find(item => item.key === command.requestKey);
    if (original) {
      if (original.requestHash !== requestHash) throw new ConflictException('原帮助请求已用于不同题目、动作或版本');
      return structuredClone(original.receipt);
    }
    assertAssistantPracticeWriter(this.store, this.students, user, session, auth);
    const snapshot = session.snapshots.find(item => item.id === questionId); if (!snapshot) throw new NotFoundException('题目不属于当前教学训练');
    const state = this.practiceDraftState(session, questionId, user.id, auth);
    if (state.attempt !== command.expectedAttempt || state.baseHash !== command.baseHash) throw new ConflictException('本题作答版本已变化，请保留输入并核对当前题目');
    if (start.commands.filter(item => ['hint', 'solution', 'guardian_demonstration'].includes(item.kind)).length >= 100)
      throw new ConflictException('已保留100次帮助操作，请先完成本组或保留原记录后核对新的安排');
    const at = new Date().toISOString(); let receipt: Record<string, unknown>;
    if (command.kind === 'hint') {
      const level = Math.min(3, start.commands.filter(item => item.questionId === questionId && item.kind === 'hint').length + 1), hintId = this.store.nextId('practice-hint');
      this.store.append('practiceHints', { id: hintId, sessionId: id, questionId, level, at, actorId: user.id, actorStudentId: session.studentId, sourceGroupId: start.id, requestKey: command.requestKey });
      receipt = { kind: 'hint', hintId, level, hint: assistantPracticeHint(group.atomSnapshot, level), providedAt: at };
    } else if (command.kind === 'solution') receipt = { kind: 'solution', referenceAnswer: structuredClone(snapshot.answer), analysis: snapshot.analysis, providedAt: at };
    else receipt = { kind: 'guardian_demonstration', notice: ASSISTANT_DEMONSTRATION_NOTICE, providedAt: at };
    const result=this.assistantPracticeRecordCommand(start, command.kind, user.id, questionId, command, command.requestKey, receipt, at);
    this.retention.capturePractice(session,[command.kind==='hint'?'practice-hint:'+receipt.hintId:'practice-help:'+start.id+':'+command.requestKey]);
    return result;
  }
  private assistantPracticeComplete(user: InMemoryUserAccount, session: PracticeSession, value: unknown, auth?: InMemoryAuthSession) {
    const { start } = assertAssistantPracticeWriter(this.store, this.students, user, session, auth, false), command = validate(assistantPracticeCompleteSchema, value);
    const requestHash = assistantPracticeCommandHash(start.id, user.id, 'complete', null, command), previous = start.commands.find(item => item.key === command.requestKey);
    if (previous) {
      if (previous.requestHash !== requestHash) throw new ConflictException('原完成请求已用于不同内容');
      return structuredClone(previous.receipt);
    }
    assertAssistantPracticeWriter(this.store, this.students, user, session, auth);
    const attempts = this.store.select('practiceAttempts', { sessionId: session.id });
    if (command.completionFingerprint !== assistantPracticeCompletionFingerprint(session, attempts)) throw new ConflictException('本组答案状态已变化，请核对完整作答后结束');
    if (session.questionIds.some(questionId => !attempts.some(item => item.questionId === questionId))) throw new BadRequestException('每道题都需本人回答或明确跳过，才能结束本组');
    const at = new Date().toISOString(); session.status = 'completed'; session.completedAt = at;
    const receipt = { kind: 'complete', sessionId: session.id, status: 'completed', completedAt: at, completionFingerprint: command.completionFingerprint };
    this.assistantPracticeRecordCommand(start, 'complete', user.id, null, command, command.requestKey, receipt, at);
    this.events.publish('learning.practice_completed', { studentId: session.studentId, sessionId: session.id, planId: null, actionId: session.actionId, origin: 'assistant_artifact' });
    return receipt;
  }
  private assertControlledGuidanceWriter(user:InMemoryUserAccount|undefined,session:PracticeSession){if(session.controlledGuidanceOrigin&&(!user||user.role!=='student'||!this.store.find('users',{id:user.id,role:'student',status:'active'})||!this.store.find('students',{id:session.studentId,userId:user.id})))throw new ForbiddenException('这份条件指导由孩子本人完成，家长可回看原记录。');}
  private assertActive(session: PracticeSession, user?: InMemoryUserAccount, auth?: InMemoryAuthSession) {
    this.assertControlledGuidanceWriter(user,session);
    if(session.controlledGuidanceOrigin&&user&&session.planId&&this.guidance.get(user,session.planId).impact.needsReview)throw new ConflictException('条件指导的原依据已修订，请先核对新报告；这次原活动保留回看。');
    if (session.origin === 'assistant_artifact') {
      if (!user) throw new ConflictException('请核对本人的学习入口');
      assertAssistantPracticeWriter(this.store, this.students, user, session, auth); return;
    }
    if (session.status !== 'in_progress') throw new BadRequestException('训练已结束；请使用新题验证');
    if (session.origin !== 'notebook' && !Boolean(this.store.find('diagnosticPlans', { id: session.planId, status: 'active' }))) throw new BadRequestException('计划已暂停，请先恢复计划');
  }
  submit(user: InMemoryUserAccount, id: string, input: unknown, auth?: InMemoryAuthSession) {
    const session = this.requireSession(user, id);
    this.assertControlledGuidanceWriter(user,session);
    const relation = session.origin === 'assistant_artifact' ? assertAssistantPracticeWriter(this.store, this.students, user, session, auth, false) : null;
    const assistantCommand = relation ? validate(assistantPracticeLearnerResponseSchema, input) : null;
    const command = assistantCommand ?? validate(answerSchema, input);
    if (command.draftFence && command.draftFence.actorId !== user.id) throw new ConflictException('提交所属的登录身份已变化，请读取当前账号的活动');
    const commandHash = command.draftFence ? answerIdentity(command) : undefined;
    const priorKey = this.store.find('practiceAttempts', { sessionId: id, requestKey: command.requestKey });
    if (priorKey) {
      if (priorKey.questionId !== command.questionId || priorKey.disposition !== command.disposition || !sameAnswer(priorKey.answer, command.answer ?? null) || priorKey.requestHash && priorKey.requestHash !== commandHash) throw new ConflictException('请求标识已用于不同的作答');
      if (relation) {
        const offered = relation.start.commands.find(item => item.kind === 'feedback_offered' && 'responseId' in item.input && item.input.responseId === priorKey.id);
        if (!offered?.receipt.feedback) throw new ConflictException('原教学反馈回执不完整，请保留作答并核对原记录');
        return structuredClone(offered.receipt.feedback);
      }
      return this.feedback(session, priorKey);
    }
    this.assertActive(session, user, auth);
    const snapshot = session.snapshots.find((item) => item.id === command.questionId);
    if (!snapshot) throw new BadRequestException('题目不属于当前训练');
    const previous = this.store.select('practiceAttempts', { sessionId: id, questionId: command.questionId });
    const draft = session.drafts?.[command.questionId];
    assertAnswerDraftFence(this.practiceDraftState(session, command.questionId, user.id, auth), command.draftFence,
      draft?.protocol === 'answer-draft-v2' || previous.some(row => !!row.requestHash));
    if (previous.length >= 5) throw new BadRequestException('本题已练习五次，先查看指导后换一题');
    const mediaIds = command.disposition === 'answered' ? this.media.assertAnswer(user, { kind: 'practice', sessionId: id, itemId: command.questionId }, command.answer, false, auth) : [];
    const grade = command.disposition === 'skip' ? { score: null, correct: null, status: 'skipped' as const, reason: '本题跳过，不计为错误。' } :
      gradeResponse(snapshot.answerSchema as QuestionAnswerSchema, snapshot.answer, command.answer);
    const attempt: PracticeAttempt = { id: this.store.nextId('practice-attempt'), sessionId: id, questionId: command.questionId,
      requestKey: command.requestKey, ...(commandHash ? { requestHash: commandHash } : {}), answer: command.answer ?? null, disposition: command.disposition, ...grade,
      hintLevel: Math.max(0, ...this.store.select('practiceHints', { sessionId: id, questionId: command.questionId }).map((item) => item.level)),
      attempt: previous.length + 1, solutionExposedBefore: session.origin === 'notebook' || previous.length > 0 || Boolean(relation?.start.commands.some(item => item.questionId === command.questionId && ['solution', 'guardian_demonstration'].includes(item.kind))),
      elapsedMs: command.elapsedMs, submittedAt: new Date().toISOString(), ...(relation && assistantCommand ? { actorId: user.id, actorRole: 'student' as const,
        actorStudentId: session.studentId, learnerExplanation: assistantCommand.learnerExplanation, assistantInput: structuredClone(assistantCommand), assistantHelpSequence: relation.start.commands.length } : {}) };
    this.store.append('practiceAttempts', attempt);
    this.retention.capturePractice(session,['practice-attempt:'+attempt.id]);
    this.media.bind(mediaIds, attempt.id);
    if (session.drafts && draft?.protocol !== 'answer-draft-v2') delete session.drafts[command.questionId];
    if (relation) {
      const feedback = assistantPracticeFeedback(session, attempt);
      this.assistantPracticeRecordCommand(relation.start, 'feedback_offered', user.id, command.questionId, { responseId: attempt.id },
        'feedback:' + attempt.id, { kind: 'feedback_offered', responseId: attempt.id, providedAt: attempt.submittedAt, feedback }, attempt.submittedAt);
    }
    this.events.publish('learning.practice_response', { studentId: session.studentId, sessionId: id, attemptId: attempt.id, questionId: command.questionId });
    return this.feedback(session, attempt);
  }
  private feedback(session: PracticeSession, attempt: PracticeAttempt) {
    attempt = this.effectiveAttempt(attempt);
    const snapshot = session.snapshots.find((item) => item.id === attempt.questionId)!;
    if (session.origin === 'assistant_artifact') return assistantPracticeFeedback(session, attempt,
      this.store.select('practiceScoringRevisions', { responseId: attempt.id }).map(({ requestHash: _hash, ...item }) => item));
    return { attempt: this.publicAttempt(attempt), analysis: snapshot.analysis, referenceAnswer: snapshot.answer,
      reviewHistory: this.store.select('practiceScoringRevisions', { responseId: attempt.id }).map(({ requestHash: _hash, ...item }) => item),
      notice: attempt.status === 'pending_review' ? '已保存表达，等待按量规复核。' : attempt.correct ?
        attempt.attempt === 1 && !attempt.hintLevel && !attempt.solutionExposedBefore ? '这道题已独立完成。稍后用新题看看是否能迁移。' : '这次订正有进展，再用独立新题验证。' : '先看看卡住的步骤，可以查看指导、重试或换一题。' };
  }

  private publicAttempt(attempt: PracticeAttempt) { return assistantPracticePublicAttempt(attempt); }

  effectiveAttempt(attempt: PracticeAttempt): PracticeAttempt {
    const revision = this.store.select('practiceScoringRevisions', { responseId: attempt.id }).sort((a, b) => b.version - a.version)[0];
    return revision ? { ...attempt, score: revision.score, correct: revision.score === 1, status: 'scored', reason: revision.reason } : attempt;
  }

  reviewScore(user: InMemoryUserAccount, responseId: string, input: unknown) {
    const attempt = this.store.find('practiceAttempts', { id: responseId });
    if (!attempt) throw new NotFoundException('训练作答不存在');
    const session = this.store.find('practiceSessions', { id: attempt.sessionId })!;
    this.students.assertCanReviewStudent(user, session.studentId);
    if (attempt.disposition !== 'answered') throw new BadRequestException('跳过的题目不能复核评分');
    const snapshot = session.snapshots.find((item) => item.id === attempt.questionId)!;
    const prepared = prepareScoringReview(input, snapshot.answerSchema as QuestionAnswerSchema,
      this.store.select('practiceScoringRevisions', { responseId: attempt.id }));
    if (prepared.existing) return prepared.existing;
    const revision = { id: this.store.nextId('practice_scoring_revision'), responseId, ...prepared.data!, reviewerId: user.id, createdAt: new Date().toISOString() };
    this.store.append('practiceScoringRevisions', revision);
    this.events.publish('learning.score_reviewed', { responseId, revisionId: revision.id, studentId: session.studentId, actorId: user.id });
    return revision;
  }
  hint(user: InMemoryUserAccount, id: string, questionId: string, input?: unknown, auth?: InMemoryAuthSession) {
    const session = this.requireSession(user, id);
    if (session.origin === 'assistant_artifact') {
      assertAssistantPracticeWriter(this.store, this.students, user, session, auth, false);
      const command = validate(assistantPracticeHelpSchema, input); if (command.kind !== 'hint') throw new BadRequestException('此入口只接收明确的提示请求');
      const result = this.assistantPracticeHelp(user, id, questionId, command, auth);
      return { level: result.level as number, hint: result.hint as string };
    }
    this.assertActive(session, user, auth);
    if (session.status !== 'in_progress' || !session.questionIds.includes(questionId)) throw new BadRequestException('当前题目不可获取提示');
    const plan = session.planId ? this.store.find('diagnosticPlans', { id: session.planId }) : undefined;
    const atom = session.atomSnapshot ?? this.store.find('diagnosticSessions', { id: plan?.baselineSessionId })?.atomSnapshots?.find(atom => atom.id === session.atomId);
    const level = Math.min(3, 1 + this.store.select('practiceHints', { sessionId: id, questionId: questionId }).length);
    const hint={id:this.store.nextId('practice-hint'),sessionId:id,questionId,level,at:new Date().toISOString()};
    this.store.append('practiceHints',hint);this.retention.capturePractice(session,['practice-hint:'+hint.id]);
    return { level, hint: level === 1 ? `先说说题目让你做什么，再想想“${atom?.name ?? '当前任务'}”的关键条件。` : level === 2 ?
      `把思路拆开：${atom?.objective ?? '先列出已知条件和需要解决的目标'}。每做一步，核对一次条件。` : `可以请家长示范“${atom?.name ?? '当前任务'}”中的一个关键步骤，再自己解释并完成剩余部分。提示后的表现会单独记录。` };
  }
  complete(user: InMemoryUserAccount, id: string, input?: unknown, auth?: InMemoryAuthSession) {
    const session = this.requireSession(user, id);
    this.assertControlledGuidanceWriter(user,session);
    if (session.origin === 'assistant_artifact') return this.assistantPracticeComplete(user, session, input, auth);
    const view = this.view(user, id);
    if (session.status !== 'completed') this.assertActive(session, user, auth);
    if (view.summary.attempted !== view.summary.total) throw new BadRequestException('每一道不同的题都需作答或明确跳过，才能结束活动');
    if (session.status !== 'completed') {
      session.status = 'completed'; session.completedAt = new Date().toISOString();
      this.events.publish('learning.practice_completed', { studentId: session.studentId, sessionId: id, planId: session.planId, actionId: session.actionId });
    }
    return this.view(user, id);
  }
  mistakes(user: InMemoryUserAccount, studentId: string, subject: Subject, all = false) {
    this.students.assertCanAccessStudent(user, studentId);
    const ended = new Set(this.store.select('diagnosticSessions', { studentId, subject, status: ['completed', 'aborted'] }).map(session => session.id));
    const diagnostic = this.diagnostics.effectiveResponses(studentId, subject).filter((item) => ended.has(item.sessionId) && (item.correct === false || item.status === 'pending_review'));
    const rows = diagnostic.map((item) => {
      const session = this.store.find('diagnosticSessions', { id: item.sessionId });
      return { id: item.id, kind: 'measurement', atomId: item.atomId, questionId: item.questionId,
        reason: item.gradingReason, status: item.status, answer: item.answer, at: item.submittedAt,
        atomSnapshot: session?.atomSnapshots?.find(atom => atom.id === item.atomId),
        snapshot: session?.questionSnapshots.find((question) => question.id === item.questionId) };
    });
    for (const session of this.store.select('practiceSessions', { studentId: studentId, subject: subject })) {
      if (session.origin === 'notebook') continue;
      for (const questionId of session.questionIds) {
        const original = session.origin === 'assistant_artifact' ? this.orderedPracticeAttempts(session, questionId)[0]
          : this.store.find('practiceAttempts', { sessionId: session.id, questionId: questionId });
        const first = original ? this.effectiveAttempt(original) : null;
        if (!first || (first.correct !== false && first.status !== 'pending_review')) continue;
        const plan = session.planId ? this.store.find('diagnosticPlans', { id: session.planId }) : undefined;
        rows.push({ id: first.id, kind: 'practice', atomId: session.atomId, questionId, reason: first.reason, status: first.status,
          atomSnapshot: session.atomSnapshot ?? this.store.find('diagnosticSessions', { id: plan?.baselineSessionId })?.atomSnapshots?.find(atom => atom.id === session.atomId),
          answer: first.answer, at: first.submittedAt, snapshot: session.snapshots.find((item) => item.id === questionId) });
      }
    }
    return rows.sort((a, b) => b.at.localeCompare(a.at)).slice(0, all ? rows.length : 100).map(({ snapshot, atomSnapshot, ...item }) => ({ ...item,
      atomName: atomSnapshot?.name ?? item.atomId,
      stem: snapshot?.stem ?? '原始题目暂不可用', analysis: snapshot?.analysis ?? '', referenceAnswer: snapshot?.answer ?? null,
      hypothesis: atomSnapshot ? this.store.select('diagnosticHypotheses', { studentId, atomId: item.atomId }).find(hypothesis =>
        hypothesis.ruleVersion === DIAGNOSIS_VERSION && hypothesis.atomDefinitionFingerprint === atomDefinitionFingerprint(atomSnapshot) &&
        !['contradicted', 'resolved', 'withdrawn'].includes(hypothesis.status)) ?? null : null }));
  }
  overview(user: InMemoryUserAccount) {
    if (user.role === 'admin') return this.knowledgeOverview(user, this.store.inspect('students'));
    const ids = new Set(this.store.select('bindings',{parentUserId:user.id,status:'active'}).map(binding=>binding.studentId));
    if (!ids.size) return this.knowledgeOverview(user, []);
    return this.knowledgeOverview(user, ids.size > 10000 ? this.store.inspect('students').filter(row=>ids.has(row.id))
      : this.store.select('students',{id:[...ids]}));
  }
  /** The learner's own knowledge view: same per-subject reads, each keeping its learner projection. */
  learnerKnowledge(user: InMemoryUserAccount, studentId: string) {
    if (user.role !== 'student') throw new ForbiddenException('本人知识视图仅供孩子本人的学习身份使用');
    this.students.assertCanAccessStudent(user, studentId);
    return this.knowledgeOverview(user, this.store.select('students',{id:studentId}));
  }
  private knowledgeOverview(user: InMemoryUserAccount, children: ReadonlyArray<{ id: string; nickname: string; grade: number }>) {
    return { generatedAt: new Date().toISOString(), day: studyDay(), children: children.map((child) => ({ id: child.id, nickname: child.nickname,
      grade: child.grade, subjects: (['math', 'chinese', 'english', 'chemistry'] as Subject[]).map((subject) => {
        const {profile,responses} = this.diagnostics.profileWithResponses(user, child.id, subject);
        const sessions = this.diagnostics.listSessions(user, child.id, subject), last = sessions.find((item) => item.status === 'completed');
        const today = this.today(user, child.id, subject, sessions);
        const learned = new Set(profile.scope?.learnedAtomIds ?? []), estimates = profile.estimates.filter((item) => learned.has(item.atomId));
        const weekStart = Date.now() - 7 * 86_400_000;
        const children = !learned.size ? [] : this.store.inspect('knowledgeAtoms')
          .filter(atom => atom.subject===subject && atom.status==='published' && atom.parentId && learned.has(atom.parentId));
        const subpointEstimates = children.flatMap(atom => {
          const estimate = profile.estimates.find(row => row.atomId === atom.id), parent = this.store.find('knowledgeAtoms', { id: atom.parentId! });
          return estimate && parent?.prerequisiteIds.includes(atom.id) ? [{ ...estimate, parentAtomId: parent.id, parentAtomName: parent.name }] : [];
        });
        return { subject, scope: profile.scope, estimates, hypotheses: profile.hypotheses, today, subpointEstimates,
          componentObservations: profile.componentObservations.filter(row => learned.has(row.sourceAtomId)).slice(-30),
          latestSessionId: last?.id ?? null, latestAt: last?.completedAt ?? null,
          counts: { selected: learned.size, secure: estimates.filter((item) => item.status === 'secure').length,
            unknown: estimates.filter((item) => item.status === 'unknown').length,
            needsEvidence: estimates.filter((item) => item.status === 'insufficient').length },
          week: { completedAssessments: sessions.filter((item) => item.status === 'completed' && Date.parse(item.completedAt!) >= weekStart).length,
            completedActivities: this.store.select('practiceSessions',{studentId:child.id,subject,status:'completed'})
              .filter(item=>Date.parse(item.completedAt!) >= weekStart).length,
            observations: responses.filter((item) => Date.parse(item.submittedAt) >= weekStart).length },
          trend: this.store.select('diagnosticReports', { 'report.studentId': child.id, 'report.subject': subject })
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).filter((item, index, all) => !all.slice(index + 1).some((other) => other.sessionId === item.sessionId))
            .filter((item) => user.role !== 'student' || sessions.some((session) => session.id === item.sessionId)).slice(-8)
            .map((item) => ({ at: item.createdAt, sessionId: item.sessionId, measuredPoints: item.report.estimates.filter((estimate) => estimate.scoredCount > 0).length,
              sufficientPoints: item.report.estimates.filter((estimate) => !['unknown', 'insufficient'].includes(estimate.status)).length })) };
      }) })) };
  }
}

function promptAtomScore(prompt: string, name: string) {
  const clean = (value: string) => value.toLocaleLowerCase('zh-CN').replace(/[\s\p{P}\p{S}]/gu, '');
  const source = clean(prompt), target = clean(name); let best = 0;
  for (let start = 0; start < target.length; start += 1) for (let length = 2; length <= target.length - start; length += 1)
    if (source.includes(target.slice(start, start + length))) best = Math.max(best, length);
  return best;
}
