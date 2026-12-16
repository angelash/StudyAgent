import { failGenerationTask } from '../ai/gateway-error';
import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { RetentionService } from '../diagnostics/retention.service';
import { InMemoryStoreService } from '../../infrastructure/in-memory-store.service';
import { StudentsService } from '../students/students.service';
import { XiaojiuChatService } from '../ai/xiaojiu-chat.service';
import { ConnectionError } from '../ai/xiaojiu-project';
import { isTeachingPortalModel, teachingReply } from '../ai/teaching-portal-project';
import { guardTeachingOutput } from '../ai/teaching-output-guard';
import { learnerAudience } from '../ai/learner-audience';
import { freezeSpeechTrack } from './classroom-presentation';
import { classroomTurnKind, turnAuthority } from './classroom-turn.service';
import { ClassroomTurnDrafts } from './classroom-turn-drafts';
import { freezeQuickCheck } from './classroom-quick-check';
import { quickCheckSchema } from '../ai/classroom-feedback';

const teachingModes = {
  question: '回答当前疑问，先明确困惑，再给一个可验证的小步骤。',
  example: '换一个具体例子，清楚说明条件与结论，不改变当前教学目标。',
  simplify: '用更简单的语言解释，保留必要的准确术语，不牺牲概念准确性。',
  prerequisite: '梳理需要的基础。未提供已审核先修资料时明确说这是讲解建议，不声称已经测出根因。',
  compare: '按相同维度比较两种表达或情境，交代共同点、差别与适用条件。',
};

@Injectable()
export class ClassroomTurnWorkerService implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private current?: Promise<boolean>;
  private abort?: AbortController;
  private stopping = false;
  private readonly logger = new Logger(ClassroomTurnWorkerService.name);
  constructor(private readonly store: InMemoryStoreService, private readonly students: StudentsService, private readonly chat: XiaojiuChatService,private readonly retention:RetentionService,
    private readonly drafts: ClassroomTurnDrafts) {}
  onApplicationBootstrap() {
    if (process.env.STUDY_WORKER_ENABLED === 'false' || !this.store.persistence.durable) return;
    this.timer = setInterval(() => void this.runNext().catch(() => this.logger.warn('Classroom turn retained')), 1000);
    this.timer.unref();
  }
  async onModuleDestroy() { this.stopping = true; if (this.timer) clearInterval(this.timer); this.abort?.abort(); await this.current?.catch(() => {}); }
  async runNext() {
    if (this.stopping || this.current) return false;
    const pending = this.execute(); this.current = pending;
    try { return await pending; } finally { this.current = undefined; }
  }
  private async execute() {
    const task = await this.store.tasks.claim([classroomTurnKind]);
    if (!task) return false;
    const id = String(task.payload.turnId ?? ''), abort = new AbortController(); this.abort = abort;
    const fence = { id: task.id, token: task.leaseToken! };
    let projectTask = false, dispatched = false;
    const heartbeat = setInterval(() => void this.store.tasks.heartbeat(task.id, task.leaseToken!).then(async valid => {
      if (!valid) return abort.abort();
      await this.store.requestContext(() => {
        const turn = this.store.find('classroomTurns', { id, taskId: task.id });
        if (!turn) throw new Error('turn_unavailable');
        turnAuthority(this.store, this.students, turn);
      });
    }).catch(() => abort.abort()), 2000);
    heartbeat.unref();
    try {
      const snapshot = await this.store.transaction(() => {
        const turn = this.store.find('classroomTurns', { id, taskId: task.id, ownerUserId: task.ownerUserId });
        if (!turn || turn.status === 'completed' || turn.inputHash !== task.payloadHash) throw new Error('turn_unavailable');
        const project = turn.authorization.project;
        projectTask = Boolean(project) || isTeachingPortalModel(turn.modelId);
        // Check this first so an unrelated grant failure cannot make an old dispatch retryable.
        if (project && (project.attempted || project.generation !== task.generation))
          throw new ConnectionError('assistant_portal_uncertain', '请先核对小九项目');
        turnAuthority(this.store, this.students, turn);
        if (project) project.attempted = true;
        turn.status = 'running'; turn.revision++; turn.updatedAt = new Date().toISOString();
        return structuredClone(turn);
      }, { ...fence, mode: 'checkpoint', progress: { stage: 'reading' } });
      // 232 §5.1: visible steps on the existing task progress field; no new stored records.
      if (!await this.store.tasks.heartbeat(task.id, task.leaseToken!, { stage: 'explaining' })) throw Error('turn_stopped');
      const audience = await this.store.requestContext(() => {
        turnAuthority(this.store, this.students, snapshot);
        return learnerAudience(this.store, snapshot.studentId);
      });
      // 232 §5 step two: the reply shows while it is written, through the same guard (see classroom-turn-drafts).
      const project = snapshot.authorization.project;
      dispatched = Boolean(project);
      const result = project ? await teachingReply({
        owner: snapshot.ownerUserId, version: project.version, requestId: project.requestId,
        text: snapshot.context, prior: project.prior, signal: abort.signal, desktopModelId: project.desktopModelId,
        beforeSend: async () => {
          abort.signal.throwIfAborted();
          // Portal readiness and conversation checks may take time. Fence each POST
          // against cancellation, lease loss, logout and changes to the original grant.
          await this.store.transaction(() => {
            const turn = this.store.find('classroomTurns', { id, taskId: task.id, ownerUserId: task.ownerUserId });
            const current = turn?.authorization.project;
            if (!turn || turn.status !== 'running' || turn.inputHash !== snapshot.inputHash || !current?.attempted ||
                current.requestId !== project.requestId || current.loginId !== project.loginId || current.generation !== task.generation)
              throw Error('turn_unavailable');
            turnAuthority(this.store, this.students, turn);
          }, { ...fence, mode: 'checkpoint', progress: { stage: 'explaining' } });
          abort.signal.throwIfAborted();
        },
      }) : undefined;
      if (project && (!result?.portalLink || !result.reply.trim() || result.reply.length > 4000)) throw Error('invalid_project_reply');
      // Do not generate a keyed practice item while helping with a still-unanswered question.
      const feedback = !project && (!snapshot.questionId || JSON.parse(snapshot.context).submitted === true);
      const response = result ? { reply: result.reply, modelName: snapshot.modelName, board: undefined, quickCheck:undefined } :
        await this.chat.reply({ modelId: snapshot.modelId, signal: abort.signal, classroomBoard: true, classroomPresentation: true,
        classroomFeedback:feedback,
        onText: raw => this.drafts.update(id, raw, audience),
        system: '你是课堂陪伴老师。仅根据提供的已展示讲解解释概念。' + teachingModes[snapshot.intent] +
          (snapshot.practiceFocus==='reason'?'结合这次选择和可观察的条件解释可能的误区，不把推测当成学生的想法。':
            snapshot.practiceFocus==='transfer'?'换一个新场景，保持原知识目标与关键条件，让学习者独立比较。':'') +
          (feedback ? '依据本次解释设计独立的理解检查 quickCheck，不能照抄课堂原题，证据不足时填 null。' +
            '包含 prompt、三个不同的 options、唯一正确项 correctIndex（0至2）、explanation 和一个换情境同目标的 transfer。' +
            'transfer 同样有这四个字段，不再嵌套。两道题都按选项顺序提供 optionFeedback 三条不同反馈，分别点明错数可能的来源、漏查的条件或正确理由。' +
            '不要推断学习者心理，答案和解释只放在相应字段，不在讲解、板书或题面中提示选项。' : '') +
          '不替学生选择选项，不泄露或推断标准答案。题目只用于引导思路。不声称已掌握、已发现深层问题或已完成测量。板书提炼要点。不要HTML、脚本或工具调用。',
        context: snapshot.context, history: snapshot.history, message: snapshot.message });
      if (abort.signal.aborted) throw new Error('turn_stopped');
      await this.store.tasks.heartbeat(task.id, task.leaseToken!, { stage: 'checking' });
      // Learner-facing replies pass the same teaching output checks as assistant replies, stricter for a minor profile;
      // a withheld reply is never stored and the turn fails for an explicit retry.
      const check = feedback && response.quickCheck ? quickCheckSchema.parse(response.quickCheck) : undefined;
      const output = {reply:response.reply,board:response.board??null,quickCheck:check};
      const inspection = guardTeachingOutput(output, audience);
      if (!inspection.allowed) {
        this.logger.warn(`Classroom reply withheld by teaching output guard ${inspection.version}: ${inspection.reason}`);
        throw new Error('turn_policy_withheld');
      }
      if (!await this.store.tasks.heartbeat(task.id, task.leaseToken!, { stage: 'saving' })) throw Error('turn_stopped');
      await this.store.transaction(() => {
        const turn = this.store.find('classroomTurns', { id, taskId: task.id, ownerUserId: task.ownerUserId });
        if (!turn || turn.status !== 'running' || turn.inputHash !== snapshot.inputHash) throw new Error('turn_unavailable');
        const session = turnAuthority(this.store, this.students, turn), now = new Date().toISOString();
        if (audience === 'adult' && learnerAudience(this.store, turn.studentId) === 'minor' &&
            !guardTeachingOutput(output, 'minor').allowed) throw Error('turn_policy_withheld');
        if (session.messages.length >= 100) throw new Error('turn_message_limit');
        if (result) {
          const current = turn.authorization.project;
          if (!current?.attempted || current.requestId !== project?.requestId || current.loginId !== project?.loginId || current.generation !== task.generation)
            throw Error('turn_unavailable');
          current.link = result.portalLink;
        }
        this.retention.prepareClassroom(session,now);
        const userMessageId = this.store.nextId('classroom_message'), assistantMessageId = this.store.nextId('classroom_message');
        const privateModel = result ? { modelId: turn.modelId } : {};
        const reference = {...(turn.questionId ? {questionId:turn.questionId} : {}),...(turn.practiceFocus ? {practiceFocus:turn.practiceFocus} : {}),
          ...(turn.scratchVersionId ? {scratchVersionId:turn.scratchVersionId,scratchVersionNumber:turn.scratchVersionNumber} : {}),
          ...(turn.replyToMessageId ? {replyToMessageId:turn.replyToMessageId} : {})};
        const anchor = {...structuredClone(turn.position),page:Math.floor(turn.position.cursor/3)};
        session.messages.push({ id: userMessageId, role: 'user', content: turn.message, at: now, ...privateModel,...reference },
          { id: assistantMessageId, role: 'assistant', content: response.reply, modelName: response.modelName, at: now, ...privateModel,
            ...reference,anchor,...(check ? {quickCheck:freezeQuickCheck(session,assistantMessageId,check)} : {}),
            speech: freezeSpeechTrack(response.reply), ...(response.board ? { board: { ...response.board, page: Math.floor(turn.position.cursor / 3) } } : {}) });
        session.requests.push({ key: turn.requestKey, hash: turn.inputHash, kind: 'turn', messageId: assistantMessageId });
        this.retention.captureClassroomHelp(session,'classroom-message:'+assistantMessageId);
        session.revision++; session.updatedAt = now;
        Object.assign(turn, { status: 'completed', userMessageId, assistantMessageId, revision: turn.revision + 1, updatedAt: now });
      }, { ...fence, result: { turnId: id } });
    } catch (error) {
      if (projectTask) {
        const uncertain = error instanceof ConnectionError ? error.taskCode === 'assistant_portal_uncertain' : dispatched;
        const code = uncertain ? 'classroom_project_uncertain' : 'classroom_project_unavailable';
        await this.store.tasks.fail(task.id, task.leaseToken!, code, false).catch(() => {});
        return true;
      }
      // Provider failure needs an explicit retry. Shutdown/expired lease may be recovered by the durable queue.
      await failGenerationTask(this.store.tasks, task, error, abort.signal.aborted ? 'classroom_turn_stopped' : 'classroom_turn_failed', this.stopping).catch(() => {});
    } finally { clearInterval(heartbeat); this.drafts.clear(id); if (this.abort === abort) this.abort = undefined; }
    return true;
  }
}
