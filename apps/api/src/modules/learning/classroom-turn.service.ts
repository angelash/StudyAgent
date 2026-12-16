import { ClassroomTurnDrafts } from './classroom-turn-drafts';
import { scratchReference } from './classroom-scratch';
import { learnerAudience } from '../ai/learner-audience';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { classroomBoardAnchor, classroomTurnStages, type ClassroomQuickItem, type ClassroomTurnStage, type ClassroomTurnView } from '@study-agent/contracts';
import { validate } from '../../common/validation';
import { InMemoryStoreService, type InMemoryUserAccount } from '../../infrastructure/in-memory-store.service';
import type { AuthenticatedRequest } from '../../common/auth.guard';
import { assertTeachingVersion, isTeachingPortalModel, teachingSelection } from '../ai/teaching-portal-project';
import { desktopProjectView } from '../ai/desktop-project-view';
import { desktopModelSchema } from '../ai/xiaojiu-portal';
import { checkClassroomProject, confirmClassroomProject, newClassroomProject, ordinaryHistory, projectNeedsReview, projectText } from './classroom-turn-project';
import { StudentsService } from '../students/students.service';
import { XiaojiuModelsService } from '../ai/xiaojiu-models.service';
import { sessionPresentation } from './classroom-presentation';
import { visualSession } from './classroom-visual.service';
import type { ClassroomTurnRecord } from './classroom-turn-record';
import { RetentionService } from '../diagnostics/retention.service';

export const classroomTurnKind = 'classroom.turn.reply';
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}
export const turnDigest = (value: unknown) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const key = z.string().min(8).max(180);
const elapsed = z.number().int().nonnegative().max(3_600_000);
const playback = z.union([
  z.object({kind:z.literal('audio'),elapsedMs:elapsed,durationMs:elapsed.min(1)}).strict().refine(v=>v.elapsedMs<=v.durationMs),
  z.object({kind:z.literal('boundary'),charIndex:z.number().int().nonnegative(),elapsedMs:elapsed.optional()}).strict()
]);
function attemptedCheck(item?:ClassroomQuickItem) {
  if (!item?.answer) return;
  return {prompt:item.prompt,options:item.options,selectedIndex:item.answer.selectedIndex,correct:item.answer.correct};
}
const commandSchema = z.object({ requestKey: key, message: z.string().trim().min(1).max(2000), modelId: z.string().min(1).max(180),
  playback:playback.optional(), replyToMessageId:z.string().min(1).max(200).optional(),practiceFocus:z.enum(['reason','transfer']).optional(),
  scratchVersionId:z.string().min(1).max(180).optional(),
  desktopModelId: desktopModelSchema.optional(),
  intent: z.enum(['question', 'example', 'simplify', 'prerequisite', 'compare']), questionId: z.string().min(1).max(200).optional(),
  contentFingerprint: z.string().min(1).max(100), stepId: z.string().min(1).max(180), sentenceCursor: z.number().int().min(0),
  presentationVersion: z.enum(['legacy-v1', 'speech-v2']), unitId: z.string().min(1).max(100) }).strict();

/** Revalidated from a fresh transaction before a worker publishes, including the original grant. */
export function turnAuthority(store: InMemoryStoreService, students: StudentsService, turn: ClassroomTurnRecord) {
  const user = store.find('users', { id: turn.ownerUserId, status: 'active', role: turn.authorization.role });
  if (!user) throw new ForbiddenException('课堂授权已变化');
  const session = visualSession(store, students, user, turn.sessionId), auth = turn.authorization;
  if (session.studentId !== turn.studentId || session.contentFingerprint !== turn.position.contentFingerprint ||
    turnDigest(session.lesson) !== turn.lessonHash || sessionPresentation(session).version !== turn.position.presentationVersion ||
    !sessionPresentation(session).tracks[turn.position.stepId]?.units.some(unit => unit.id === turn.position.unitId && unit.text === turn.position.sentenceText))
    throw new ConflictException('课堂内容已变化');
  if (auth.bindingId && !store.find('bindings', { id: auth.bindingId, studentId: turn.studentId, parentUserId: auth.guardianId ?? user.id, status: 'active' }))
    throw new ForbiddenException('原监护授权已撤回');
  if (auth.project || isTeachingPortalModel(turn.modelId)) checkClassroomProject(store, session, turn);
  if (user.role === 'student') {
    const guardian = store.find('users', { id: auth.guardianId, status: 'active' });
    if (!guardian || !['parent', 'admin'].includes(guardian.role) ||
      !store.find('studentLearningAccess', { id: auth.accessId, studentId: turn.studentId, userId: user.id, status: 'enabled', version: auth.accessVersion }))
      throw new ForbiddenException('原学习授权已变化');
  }
  if (turn.scratchVersionId && scratchReference(session,turn).scratchVersionNumber!==turn.scratchVersionNumber)
    throw new ConflictException('原演算稿已变化，请重新核对。');
  return session;
}

@Injectable()
export class ClassroomTurnService {
  constructor(private readonly store: InMemoryStoreService, private readonly students: StudentsService, private readonly models: XiaojiuModelsService,private readonly retention:RetentionService,
    private readonly drafts: ClassroomTurnDrafts) {}

  private record(user: InMemoryUserAccount, sessionId: string, id: string) {
    visualSession(this.store, this.students, user, sessionId);
    const turn = this.store.find('classroomTurns', { id, sessionId, ownerUserId: user.id });
    if (!turn) throw new NotFoundException('插问记录不存在');
    return turn;
  }
  async view(turn: ClassroomTurnRecord, provisional?: ClassroomTurnView['task']): Promise<ClassroomTurnView> {
    const task = provisional ?? await this.store.tasks.get(turn.taskId);
    const status = turn.status === 'completed' ? 'completed' : task?.state === 'failed' ? 'failed' : task?.state === 'cancelled' ? 'cancelled' : task?.state === 'cancel_requested' ? 'cancelling' : turn.status;
    const progress = provisional ? undefined : (task as { progress?: Record<string, unknown> } | null)?.progress?.stage;
    const stage = status === 'running' && classroomTurnStages.includes(progress as ClassroomTurnStage) ? progress as ClassroomTurnStage : undefined;
    const draft = status === 'running' ? this.drafts.get(turn.id, learnerAudience(this.store, turn.studentId)) : undefined;
    const project = turn.authorization.project;
    const uncertain = project && task && (status === 'cancelled' || status === 'failed') && projectNeedsReview(project, task);
    const { id, sessionId, requestKey, message, intent, modelId, modelName, questionId, position, revision, createdAt, updatedAt, userMessageId, assistantMessageId } = turn;
    const desktop = project && isTeachingPortalModel(modelId)
      ? await desktopProjectView(turn.authorization.role, project.desktopModelId,
        () => assertTeachingVersion(turn.ownerUserId, project.version), () => status === 'completed' ? project.link : undefined)
      : {};
    return { id, sessionId, requestKey, message, intent, modelId, modelName, ...(questionId ? { questionId } : {}), position: structuredClone(position),
      ...(turn.replyToMessageId ? {replyToMessageId:turn.replyToMessageId} : {}), ...(turn.practiceFocus ? {practiceFocus:turn.practiceFocus} : {}),
      ...(turn.scratchVersionId ? {scratchVersionId:turn.scratchVersionId,scratchVersionNumber:turn.scratchVersionNumber} : {}),
      revision, createdAt, updatedAt, userMessageId, assistantMessageId, status, ...desktop, ...(stage ? { stage } : {}), ...(draft ? { draft } : {}),
      task: task ? { state: task.state, version: task.version, generation: task.generation, errorCode: uncertain ? 'classroom_project_uncertain' : task.errorCode } : null };
  }
  async list(user: InMemoryUserAccount, sessionId: string) {
    visualSession(this.store, this.students, user, sessionId);
    return Promise.all(this.store.select('classroomTurns', { sessionId, ownerUserId: user.id }).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(row => this.view(row)));
  }
  async get(user: InMemoryUserAccount, sessionId: string, id: string) { return this.view(this.record(user, sessionId, id)); }

  async create(req: AuthenticatedRequest, sessionId: string, input: unknown) {
    const { user, authSession } = req;
    const command = validate(commandSchema, input), session = visualSession(this.store, this.students, user, sessionId);
    const project = isTeachingPortalModel(command.modelId);
    if (project && (command.replyToMessageId || command.practiceFocus || command.scratchVersionId)) throw new BadRequestException('教学项目不携带原回复或练习记录。');
    if (command.desktopModelId && !project) throw new BadRequestException('请先选用小九教学连接');
    const projectBinding = project ? confirmClassroomProject(this.store, req, session.studentId) : undefined;
    const hash = turnDigest([sessionId, command.message, command.modelId, command.intent, command.questionId ?? null,
      command.contentFingerprint, command.stepId, command.sentenceCursor, command.presentationVersion, command.unitId,
      ...(command.desktopModelId ? [command.desktopModelId] : []),
      ...(command.scratchVersionId ? [{scratchVersionId:command.scratchVersionId}] : []),
      ...(command.playback || command.replyToMessageId || command.practiceFocus ? [{
        playback:command.playback,replyToMessageId:command.replyToMessageId,practiceFocus:command.practiceFocus}] : [])]);
    const previous = this.store.find('classroomTurns', { ownerUserId: user.id, requestKey: command.requestKey });
    if (previous) {
      if (previous.sessionId !== sessionId || previous.inputHash !== hash) throw new ConflictException('请求标识已用于另一插问');
      return this.view(previous); // Before message quota, position checks and model resolution.
    }
    if (session.requests.some(request => request.key === command.requestKey)) throw new ConflictException('请求标识已用于其他课堂操作');
    if (session.messages.length >= 100) throw new BadRequestException('本节对话已达到上限，请开始新的微课');
    for (const turn of this.store.select('classroomTurns', { sessionId })) {
      const task = await this.store.tasks.get(turn.taskId);
      if (task && ['queued', 'running', 'retry_wait', 'cancel_requested'].includes(task.state)) throw new ConflictException('请先完成或取消当前插问');
    }
    const step = session.lesson.steps[session.cursor], presentation = sessionPresentation(session), unit = presentation.tracks[step.id].units[session.sentenceCursor ?? 0];
    if (session.contentFingerprint !== command.contentFingerprint || session.revealed <= session.cursor || step.id !== command.stepId ||
      command.sentenceCursor !== (session.sentenceCursor ?? 0) || presentation.version !== command.presentationVersion || unit?.id !== command.unitId)
      throw new ConflictException('讲解位置已变化，请读取当前课堂后重新发送');
    const question = command.questionId ? session.lesson.questions.find(question => question.id === command.questionId) : undefined;
    if (command.questionId && !question) throw new BadRequestException('课堂题目不存在');
    if (command.playback?.kind==='boundary' && command.playback.charIndex>=unit.text.length)
      throw new BadRequestException('朗读位置不在这一句内。');
    const anchor = classroomBoardAnchor(step,command.sentenceCursor,presentation.tracks[step.id].units);
    const reference = command.replyToMessageId && session.messages.find(message=>message.id===command.replyToMessageId &&
      message.role==='assistant' && !isTeachingPortalModel(message.modelId));
    if (command.replyToMessageId && !reference) throw new BadRequestException('只能引用本课堂中可继续追问的老师回复。');
    const receipt=question && session.answers.find(answer=>answer.questionId===question.id);
    const scratch=scratchReference(session,command);
    if (command.practiceFocus && (!receipt || receipt.skipped || receipt.disposition && receipt.disposition!=='answered' ||
      command.practiceFocus==='reason' && receipt.correct)) throw new BadRequestException('请先提交本题作答，错因提问仅针对实际答错的题目。');
    const feedback=receipt ? {correct:receipt.correct,selectedIndex:receipt.selectedIndex,selectedIndices:receipt.selectedIndices,
      disposition:receipt.disposition,hintUsed:receipt.hintUsed,answerExposure:receipt.answerExposure} : undefined;
    const authorization: ClassroomTurnRecord['authorization'] = { role: user.role };
    if (projectBinding) authorization.bindingId = projectBinding;
    else if (session.studentId && user.role === 'parent') {
      const binding = this.store.find('bindings', { studentId: session.studentId, parentUserId: user.id, status: 'active' });
      if (!binding) throw new ForbiddenException();
      authorization.bindingId = binding.id;
    }
    if (user.role === 'student') {
      const access = this.store.find('studentLearningAccess', { studentId: session.studentId, userId: user.id, status: 'enabled', version: authSession.accessVersion });
      const guardian = this.store.find('users', { id: authSession.guardianId, status: 'active' });
      if (!access || !guardian || !['parent', 'admin'].includes(guardian.role)) throw new ForbiddenException();
      Object.assign(authorization, { guardianId: guardian.id, accessId: access.id, accessVersion: access.version });
      if (guardian.role !== 'admin') {
        const binding = this.store.find('bindings', { studentId: session.studentId, parentUserId: guardian.id, status: 'active' });
        if (!binding) throw new ForbiddenException();
        authorization.bindingId = binding.id;
      }
    }
    const selection = project ? teachingSelection(user.id, command.desktopModelId) : undefined;
    if (selection) {
      authorization.project = newClassroomProject(this.store, session, selection.version, authSession.id);
      if (command.desktopModelId) authorization.project.desktopModelId = command.desktopModelId;
    }
    const model = selection ?? this.models.resolve(command.modelId), now = new Date().toISOString();
    // No answer keys, future nodes, unspoken current lines or hint text in model evidence.
    const teaching = session.lesson.steps.slice(0, session.cursor + 1).map((item, index) => ({ title: item.title,
      narration: presentation.tracks[item.id].units.slice(0, index === session.cursor ? command.sentenceCursor + 1 : undefined).map(unit => unit.text).join(' ') }));
    const turn: ClassroomTurnRecord = { id: this.store.nextId('classroom_turn'), sessionId, ownerUserId: user.id, studentId: session.studentId,
      requestKey: command.requestKey, inputHash: hash, message: command.message, intent: command.intent, modelId: model.id, modelName: model.label,
      ...(reference ? {replyToMessageId:reference.id} : {}), ...(command.practiceFocus ? {practiceFocus:command.practiceFocus} : {}),
      ...scratch,
      ...(question ? { questionId: question.id } : {}), taskId: this.store.nextId('task'), lessonHash: turnDigest(session.lesson), authorization,
      position: { contentFingerprint: command.contentFingerprint, stepId: step.id, stepTitle: step.title, cursor: session.cursor,
        ...anchor, ...(command.playback ? {playback:command.playback} : {}),
        sentenceCursor: command.sentenceCursor, presentationVersion: command.presentationVersion, unitId: unit.id, sentenceText: unit.text },
      context: project ? projectText(Boolean(session.studentId), command.intent, unit.text, command.message)
        : JSON.stringify({ title: session.lesson.title, objective: session.lesson.objective, teaching, intent: command.intent,
        ...(reference ? {priorReply:{reply:reference.content,quickCheck:attemptedCheck(reference.quickCheck),
          transfer:attemptedCheck(reference.quickCheck?.answer?.transfer)}} : {}),
        ...(question ? { practiceQuestion:{id:question.id,prompt:question.prompt,options:question.options,selectionMode:question.selectionMode ?? 'single',
          table:question.table,diagram:question.diagram}, submitted:Boolean(receipt),feedback,practiceFocus:command.practiceFocus } : {}) }),
      history: project ? [] : ordinaryHistory(session).slice(-10), status: 'queued', revision: 0, createdAt: now, updatedAt: now };
    this.retention.prepareClassroom(session,now);
    if (question) { session.hintedQuestionIds = [...new Set([...(session.hintedQuestionIds ?? []), question.id])]; session.revision++; session.updatedAt = now; }
    this.store.append('classroomTurns', turn);
    await this.store.enqueueTask({ id: turn.taskId, kind: classroomTurnKind, ownerUserId: user.id, requestKey: 'classroom-turn:' + turn.id,
      payloadHash: hash, payload: { turnId: turn.id }, maxAttempts: project ? 1 : 2, createdAt: now });
    return this.view(turn, { state: 'queued', generation: 1, version: 1, errorCode: null });
  }
  async control(req: AuthenticatedRequest, sessionId: string, id: string, action: 'cancel' | 'retry', input: unknown) {
    const { user } = req;
    const command = validate(z.object({ generation: z.number().int().min(1), version: z.number().int().min(1) }).strict(), input);
    const turn = this.record(user, sessionId, id), task = await this.store.tasks.get(turn.taskId);
    const project = turn.authorization.project;
    if (action === 'retry' && (project || isTeachingPortalModel(turn.modelId))) confirmClassroomProject(this.store, req, turn.studentId);
    if (!task || task.generation !== command.generation) throw new ConflictException('插问已更新，请读取最新状态');
    if (turn.status === 'completed' || action === 'cancel' && task.state === 'cancelled') return this.view(turn);
    if (action === 'retry') {
      if (task.version !== command.version || !['cancelled', 'failed'].includes(task.state)) throw new ConflictException('请读取失败或取消状态后重试');
      // An explicit, authenticated retry renews only the login, never the original pairing or learner binding.
      if (project) project.loginId = req.authSession.id;
      turnAuthority(this.store, this.students, turn);
      if (project) {
        if (projectNeedsReview(project, task))
          throw new ConflictException('本次提问可能已发送，请先在小九核对，不能重复投递。');
        project.generation = task.generation + 1;
        project.attempted = false;
      }
      for (const other of this.store.select('classroomTurns', { sessionId })) {
        if (other.id === id) continue;
        const active = await this.store.tasks.get(other.taskId);
        if (active && ['queued', 'running', 'retry_wait', 'cancel_requested'].includes(active.state)) throw new ConflictException('当前已有另一插问');
      }
      turn.status = 'queued'; turn.revision++; turn.updatedAt = new Date().toISOString();
    } else if (!['queued', 'running', 'retry_wait', 'cancel_requested'].includes(task.state)) return this.view(turn);
    await this.store.controlTask({ id: task.id, action, expectedVersion: task.version, actorId: user.id });
    return this.view(turn, { state: action === 'retry' ? 'queued' : ['running', 'cancel_requested'].includes(task.state) ? 'cancel_requested' : 'cancelled',
      version: task.version + 1, generation: task.generation + (action === 'retry' ? 1 : 0), errorCode: null });
  }
}
