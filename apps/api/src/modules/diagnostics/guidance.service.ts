import { RetentionService } from './retention.service';
import { isIndependentRetention } from './retention-evidence-projection';
import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { DiagnosticGuidancePlan, GuidanceAction, GuidancePlanRevision, GuidancePlanView, LearningScope,
  LearningSourceCitation, Subject, GuidanceModelText } from '@study-agent/contracts';
import { InMemoryStoreService, InMemoryUserAccount } from '../../infrastructure/in-memory-store.service';
import { DomainEventBusService } from '../../infrastructure/domain-event-bus.service';
import { validate } from '../../common/validation';
import { StudentsService } from '../students/students.service';
import { DiagnosticsService } from './diagnostics.service';
import { estimateMastery, MEASUREMENT_VERSION, weightedEvidence } from './measurement';
import { eligibleMeasurements } from './curriculum.service';
import { FAMILY_IDENTITY_VERSION } from './family-identity';
import { reportMeasurementVersion } from './measurement-compatibility';
import { TextbookRegistryService } from './textbook-registry.service';
import { textbookSourceCitations } from './learning-source-citation';
import { guidanceModelPort, type GuidanceModelPort } from './guidance-model-record';
import { controlledSessionOf } from './controlled-session-origin';
import { controlledGuidanceBasis, controlledGuidanceBaseline, controlledGuidanceReportFingerprint } from './controlled-guidance-basis';
import { atomDefinitionFingerprint } from './measurement-definition';

const controlledSourceSchema=z.object({sessionId:z.string().min(1).max(180),expectedReportVersion:z.number().int().positive(),expectedReportFingerprint:z.string().regex(/^[a-f0-9]{64}$/),stateId:z.string().min(1).max(180),acknowledgeObservationOnly:z.literal(true)}).strict();

const createPlanSchema = z.object({
  baselineSessionId: z.string().min(1).max(180), minutesPerDay: z.number().int().min(5).max(60),
  useAi: z.boolean().default(true),
  requestKey: z.string().min(8).max(180).optional(), modelId:z.string().trim().min(1).max(180).optional(),
  expectedReportVersion:z.number().int().positive().optional(),
  controlledSource:controlledSourceSchema.optional(),
}).strict();
const versionedCommand = { expectedRevision: z.number().int().positive().optional(), requestKey: z.string().min(8).max(180).optional() };
const reasonSchema = z.string().trim().min(5).max(1500);
const inputHash = (kind: string, input: unknown) => createHash('sha256').update(JSON.stringify({ kind, input })).digest('hex');

@Injectable()
export class GuidanceService {
  constructor(private readonly store: InMemoryStoreService, private readonly students: StudentsService,
    private readonly diagnostics: DiagnosticsService, private readonly events: DomainEventBusService,
    private readonly textbooks: TextbookRegistryService, private readonly moduleRef: ModuleRef,private readonly retention:RetentionService) {}

  private sourceCitations(scope: LearningScope, atomId: string): LearningSourceCitation[] {
    if (!scope.textbookVolumeId) return [];
    const book = this.textbooks.all().find(candidate => candidate.id === scope.textbookVolumeId);
    if (!book) return [];
    const detail = this.textbooks.detail(book.id);
    return textbookSourceCitations(scope, atomId, book, detail);
  }

  async create(user: InMemoryUserAccount, studentId: string, input: unknown) {
    const command = validate(createPlanSchema, input);
    if(command.controlledSource&&(command.useAi||!command.requestKey||!command.expectedReportVersion))throw new BadRequestException('请先明确保存双来源规则计划、普通报告版本与原命令，再按需要请求模型说明。');
    if (!command.useAi && command.modelId) throw new BadRequestException('未请求AI建议时请勿指定模型');
    for (let attempt=0;attempt<2;attempt++) try { return await this.store.transaction(()=>this.createRulePlan(user,studentId,command)); }
    catch(error) { if (!(error instanceof ConflictException) || attempt===1) throw error; }
    throw new ConflictException('请读取原计划创建结果后重试');
  }
  /** Internal adapter: outer durable transaction commits the source link and original plan together. */
  createInCurrentTransaction(user:InMemoryUserAccount,studentId:string,value:unknown){const command=validate(createPlanSchema,value);if(command.useAi||command.modelId)throw new BadRequestException('来源指导先明确保存规则计划，再按原计划请求固定模型建议。');return this.createRulePlan(user,studentId,command);}
  private async createRulePlan(user: InMemoryUserAccount, studentId: string, command: z.infer<typeof createPlanSchema>) {
    this.students.assertGuardian(user, studentId);
    if(command.controlledSource&&(command.useAi||!command.requestKey||!command.expectedReportVersion))throw new BadRequestException('请保存原双来源规则计划命令。');
    const creationHash=inputHash('create',{studentId,...command});
    if(command.requestKey) {
      const previous=this.store.find('guidancePlanRevisions',{actorId:user.id,requestKey:command.requestKey});
      if(previous) {
        if(previous.kind!=='created'||previous.inputHash!==creationHash)throw new ConflictException('请求键已用于不同的计划创建或其他操作');
        return this.get(user,previous.planId);
      }
    }
    const session = this.diagnostics.requireSession(user, command.baselineSessionId);
    if (session.studentId !== studentId || session.status !== 'completed') throw new BadRequestException('请先完成当前孩子的评测');
    if(controlledSessionOf(session))throw new BadRequestException('受控两侧只提供原因观察。指导计划还需要普通独立评测作为能力与保持基准。');
    const report = this.diagnostics.report(user, session.id);
    if(command.expectedReportVersion!==undefined&&command.expectedReportVersion!==(report.version??1))throw new ConflictException('原评测报告已修订，请核对当前版本后重新制定计划');
    if (this.diagnostics.analysisCompatibility(report).requiresReanalysis) throw new ConflictException('能力或题族计量方法已更新或原依据无法核对，请先重新分析原报告，再制定指导计划');
    if (!session.atomSnapshots) throw new BadRequestException('历史评测未保存知识定义，请完成一轮新评测后建立指导计划');
    if (this.diagnostics.changedPlanDefinitions(session, report.estimates.map(estimate => estimate.atomId)).length) {
      throw new ConflictException('知识定义已调整，请按当前定义重新评测后建立计划');
    }
    const atomMap = new Map(this.store.inspect('knowledgeAtoms').map((atom) => [atom.id, atom]));
    const controlled=command.controlledSource?this.controlledSource(user,studentId,command.controlledSource):null;
    if(controlled){const original=this.store.find('diagnosticReports',{sessionId:session.id,version:report.version??1});if(!original)throw new ConflictException('普通独立原报告无法核对');try{controlledGuidanceBaseline(session,original,controlled.basis,this.store.select('diagnosticResponses',{studentId}));}catch{throw new ConflictException('请先完成同一目标与定义的普通独立评测；受控观察不能补成能力或保持基准。');}}
    const activeHypotheses = report.hypotheses.filter((item) => !['contradicted', 'resolved', 'withdrawn'].includes(item.status));
    // An adopted lesson can sit inside a wider confirmed textbook scope. Keep
    // this plan on that lesson's frozen targets while preserving the full report.
    const estimates = session.teachingOrigin ? report.estimates.filter(estimate => session.coverage.some(point => point.atomId === estimate.atomId)) : report.estimates;
    const prioritized = [...estimates].sort((a, b) => {
      const rootA = activeHypotheses.some((hypothesis) => hypothesis.cause === 'prerequisite_gap' && hypothesis.status === 'supported' && hypothesis.probeAtomIds.includes(a.atomId));
      const rootB = activeHypotheses.some((hypothesis) => hypothesis.cause === 'prerequisite_gap' && hypothesis.status === 'supported' && hypothesis.probeAtomIds.includes(b.atomId));
      return Number(rootB) - Number(rootA) || (a.mastery ?? 0) - (b.mastery ?? 0);
    }).filter((item) => item.status !== 'secure').slice(0, Math.min(3, Math.max(1, Math.floor(command.minutesPerDay / 5))));
    if (!prioritized.length) prioritized.push(...estimates.slice(0, 1));
    if(controlled){const target=report.estimates.find(estimate=>estimate.atomId===controlled.basis.atomId);if(!target)throw new ConflictException('普通基准没有这条受控观察的原目标。');prioritized.splice(0,prioritized.length,target);}
    const now = new Date();
    const perAction = Math.floor(command.minutesPerDay / Math.max(prioritized.length, 1));
    const effectiveResponses = new Map(this.diagnostics.effectiveResponses(studentId, session.subject).map(response => [response.id, response]));
    const actions: GuidanceAction[] = prioritized.map((estimate, index) => {
      const atom = atomMap.get(estimate.atomId)!;
      const sourceCitations = this.sourceCitations(session.scopeSnapshot, atom.id);
      const hypothesis = activeHypotheses.find((item) => item.atomId === atom.id || item.probeAtomIds.includes(atom.id));
      const observedIndependentAnswer = estimate.evidenceIds.some(id => {
        const response = effectiveResponses.get(id);
        return response?.disposition === 'answered' && response.status === 'scored' && !response.hintLevel && !response.priorExposure;
      });
      const unknown = estimate.status === 'unknown' || estimate.status === 'insufficient' || !observedIndependentAnswer;
      const resourceQuestionIds = eligibleMeasurements(this.store, [atom.id])
        .map((item) => item.questionId).filter((id, position, all) => all.indexOf(id) === position &&
          Boolean(this.store.find('questions', { id: id, status: 'published' })) &&
          this.store.select('questionSources', { questionId: id, reviewStatus: 'approved' }).some(s => s.licenseClass !== 'C_PUBLIC_REFERENCE_ONLY')).slice(0, 4);
      const actionId=this.store.nextId('action');
      if(controlled)return {id:actionId,atomId:atom.id,hypothesisId:null,evidenceIds:estimate.evidenceIds,title:controlled.basis.cause==='language_condition_gap'?`核对文字中的必要条件：${atom.name}`:`核对相关条件与无关信息：${atom.name}`,
        activity:controlled.basis.cause==='language_condition_gap'?'让孩子先用自己的话复述题目要求，标出每个必要条件，把原句与简洁表达逐一对应；示范一次后减少帮助，让孩子独立解释条件怎样用于解题。同时保留知识、操作与评分等其他解释。':'让孩子说明每条信息是否参与解决目标，分别解释保留和排除的理由；示范一次后减少帮助，独立选择必要条件。不要把排除文字的技巧替代所需知识与操作。',
        minutes:command.minutesPerDay,successCriterion:'能独立解释必要条件及其作用。实际教学后另用至少两个未曝光的独立配对同时核查支持与反证；活动完成不关闭原因，普通保持仍按真实间隔独立复测。',resourceQuestionIds,retestAt:new Date(now.getTime()+86_400_000).toISOString(),sourceCitations,
        ...(atom.teaching?.reviewStatus==='approved'?{teachingSnapshot:{atomVersion:atom.version,teaching:structuredClone(atom.teaching),sourceCitations}}:{})};
      return { id: actionId, atomId: atom.id, hypothesisId: hypothesis?.id ?? null,
        evidenceIds: estimate.evidenceIds, title: `${unknown ? '先补充证据' : '逐步巩固'}：${atom.name}`,
        activity: unknown ? `先做两个不同题族的独立小测，观察“${atom.objective}”。根据表现决定是否需要讲解。` :
          `先让孩子说清“${atom.objective}”，示范一个关键步骤，再完成新题。${hypothesis?.nextAction ?? '逐步减少提示，并让孩子说明为什么这样做。'}`,
        minutes: perAction + (index === 0 ? command.minutesPerDay % Math.max(prioritized.length, 1) : 0),
        successCriterion: `${atom.successCriterion}；至少两个新题族独立完成，再安排迁移与延迟验证。`,
        resourceQuestionIds, retestAt: new Date(now.getTime() + 86_400_000).toISOString(),
        sourceCitations,
        ...(atom.teaching?.reviewStatus === 'approved' ? { teachingSnapshot: { atomVersion: atom.version,
          teaching: structuredClone(atom.teaching), sourceCitations } } : {}) };
    });
    const plan: DiagnosticGuidancePlan = {
      id: this.store.nextId('guidance'), studentId, subject: session.subject, baselineSessionId: session.id,
      version: this.store.select('diagnosticPlans', { studentId: studentId, subject: session.subject }).length + 1,
      source: 'rules', status: 'proposed', minutesPerDay: command.minutesPerDay,
      summary: `每天 ${command.minutesPerDay} 分钟，围绕 ${actions.map((item) => atomMap.get(item.atomId)?.name).join('、')} 先验证再指导；复测后调整。`,
      actions, evidenceIds: [...new Set(actions.flatMap((item) => item.evidenceIds))], createdAt: now.toISOString(), aiStatus: 'not_requested',
      revision: 1, baselineReportVersion: report.version ?? 1,
      baselineMeasurementVersion: reportMeasurementVersion(report), baselineFamilyIdentityVersion: report.familyIdentityVersion,
      ...(controlled?{controlledBasis:controlledGuidanceBasis(controlled.row,controlled.basis.stateId,actions[0].id)}:{}),
    };
    this.store.append('diagnosticPlans', plan);
    const savedPlan=this.store.find('diagnosticPlans',{id:plan.id})!;
    let modelRequest:NonNullable<GuidancePlanView['modelRequest']>={status:'not_requested',reason:'原规则计划已保存，可按需要请求说明建议'};
    if(command.useAi)try {
      const suggestion=await this.moduleRef.get<GuidanceModelPort>(guidanceModelPort,{strict:false}).createInCurrentTransaction(user,plan.id,{expectedRevision:1,
        requestKey:'initial-'+inputHash('initial-suggestion',{owner:user.id,planId:plan.id,requestKey:command.requestKey}),modelId:command.modelId??'auto'});
      modelRequest={status:'queued',suggestionId:suggestion.id,reason:'原规则计划已保存，说明建议在独立任务中生成，完成后仍需明确采用'};
    }catch(error) {
      if(!(error instanceof BadRequestException)&&!(error instanceof ServiceUnavailableException))throw error;
      savedPlan.aiStatus='unavailable';modelRequest={status:'unavailable',reason:error.message};
    }
    this.saveRevision(savedPlan, user.id, 'created', '依据当前评测建立指导计划', command.requestKey?{requestKey:command.requestKey,inputHash:creationHash}:undefined);
    this.events.publish('guidance.proposed', { planId: plan.id, studentId, source: plan.source, baselineSessionId: session.id });
    return {...this.view(user, savedPlan),modelRequest};
  }

  adoptModelText(user:InMemoryUserAccount,planId:string,expectedRevision:number,result:GuidanceModelText,
    metadata:NonNullable<DiagnosticGuidancePlan['aiAdoption']>,requestKey:string) {
    const plan=this.requirePlan(user,planId);this.students.assertGuardian(user,plan.studentId);
    if(plan.status!=='proposed'||(plan.revision??1)!==expectedRevision||this.view(user,plan).impact.needsReview)throw new ConflictException('计划或原依据已变化，请重新核对建议');
    if(result.activities.length!==plan.actions.length||new Set(result.activities.map(a=>a.actionId)).size!==plan.actions.length||result.activities.some(a=>!plan.actions.some(p=>p.id===a.actionId)))throw new BadRequestException('建议与当前行动不一致');
    this.preserveLegacy(plan,user.id);plan.summary=result.summary;
    for(const action of plan.actions)action.activity=result.activities.find(a=>a.actionId===action.id)!.activity;
    plan.source='ai';plan.aiStatus='available';plan.aiAdoption=metadata;
    this.bump(plan,user.id,'adjusted','明确采用 '+metadata.modelName+' 的说明建议；原行动定义与规则版本保留',
      {requestKey,inputHash:inputHash('model-adopt',{planId,expectedRevision,result,metadata:{...metadata,adoptedAt:undefined}})});
    this.events.publish('guidance.model_adopted',{planId,suggestionId:metadata.suggestionId,revision:plan.revision,actorId:user.id});
    return this.view(user,plan);
  }

  list(user: InMemoryUserAccount, studentId: string, subject: Subject) {
    this.students.assertCanAccessStudent(user, studentId);
    return this.store.select('diagnosticPlans', { studentId: studentId, subject: subject })
      .sort((a, b) => b.version - a.version).map(plan => this.view(user, plan));
  }

  get(user: InMemoryUserAccount, planId: string) { return this.view(user, this.requirePlan(user, planId)); }
  private controlledSource(user:InMemoryUserAccount,studentId:string,input:z.infer<typeof controlledSourceSchema>){
    this.students.assertGuardian(user,studentId);const session=this.diagnostics.requireSession(user,input.sessionId);
    if(session.studentId!==studentId||!['completed','aborted'].includes(session.status))throw new BadRequestException('请选择当前孩子已结束的原原因报告。');
    const row=this.store.select('diagnosticReports',{sessionId:session.id}).sort((a,b)=>b.version-a.version)[0];
    if(!row||row.version!==input.expectedReportVersion||controlledGuidanceReportFingerprint(row)!==input.expectedReportFingerprint)throw new ConflictException('原原因报告已有变化，请核对当前原版后再建立计划。');
    let basis;try{basis=controlledGuidanceBasis(row,input.stateId,'controlled-preview-action');}catch{throw new ConflictException('这条观察尚无至少两个独立配对的支持，先保留反证与未知。');}
    const atom=this.store.find('knowledgeAtoms',{id:basis.atomId,subject:session.subject,status:'published'});
    if(!atom||atomDefinitionFingerprint(atom)!==basis.definitionFingerprint)throw new ConflictException('原原因目标定义已变化，请按当前目标重新取得独立依据。');
    return{row,basis};
  }
  controlledOptions(user:InMemoryUserAccount,studentId:string,sessionId:string,stateId:string){
    this.students.assertGuardian(user,studentId);const source=this.diagnostics.requireSession(user,sessionId);if(source.studentId!==studentId)throw new BadRequestException('原原因报告与孩子不一致。');
    const row=this.store.select('diagnosticReports',{sessionId}).sort((a,b)=>b.version-a.version)[0];if(!row)throw new NotFoundException('原原因报告尚不存在');
    const input=validate(controlledSourceSchema,{sessionId,expectedReportVersion:row.version,expectedReportFingerprint:controlledGuidanceReportFingerprint(row),stateId,acknowledgeObservationOnly:true});
    const original=this.controlledSource(user,studentId,input),responses=this.store.select('diagnosticResponses',{studentId});
    const baselines=this.store.select('diagnosticSessions',{studentId,subject:source.subject,status:'completed'}).flatMap(session=>{
      const saved=this.store.select('diagnosticReports',{sessionId:session.id}).sort((a,b)=>b.version-a.version)[0];if(!saved)return[];
      try{controlledGuidanceBaseline(session,saved,original.basis,responses);if(this.diagnostics.analysisCompatibility(saved.report).requiresReanalysis||this.diagnostics.changedPlanDefinitions(session,[original.basis.atomId]).length)return[];return[{sessionId:session.id,reportVersion:saved.version,completedAt:session.completedAt,rawScore:saved.report.rawScore}];}catch{return[];}
    }).sort((a,b)=>(b.completedAt??'').localeCompare(a.completedAt??''));
    return{source:input,state:row.report.controlledCauses!.find(state=>state.id===stateId),baselines,notice:'普通独立原报告用于能力与保持基准；这份受控原报告仅补充任务条件指导依据。没有普通独立基准时先补评测。'};
  }
  controlledCreationResult(user:InMemoryUserAccount,studentId:string,requestKey:string){
    this.students.assertGuardian(user,studentId);validate(z.string().min(8).max(180),requestKey);const original=this.store.find('guidancePlanRevisions',{actorId:user.id,kind:'created',requestKey});
    if(!original||original.snapshot.studentId!==studentId||!original.snapshot.controlledBasis)return{state:'unknown' as const};
    const plan=original.snapshot,basis=plan.controlledBasis!,input={baselineSessionId:plan.baselineSessionId,minutesPerDay:plan.minutesPerDay,useAi:false,requestKey,expectedReportVersion:plan.baselineReportVersion,controlledSource:{sessionId:basis.sessionId,expectedReportVersion:basis.reportVersion,expectedReportFingerprint:basis.reportFingerprint,stateId:basis.stateId,acknowledgeObservationOnly:true}};
    if(inputHash('create',{studentId,...validate(createPlanSchema,input)})!==original.inputHash)throw new ConflictException('原双来源计划命令无法完整核对。');return{state:'committed' as const,input,plan:this.get(user,plan.id)};
  }
  creationResult(user:InMemoryUserAccount,studentId:string,requestKey:string) {
    this.students.assertGuardian(user,studentId);validate(z.string().min(8).max(180),requestKey);
    const receipt=this.store.find('guidancePlanRevisions',{actorId:user.id,kind:'created',requestKey});
    if(!receipt||receipt.snapshot.studentId!==studentId)return null;
    return this.get(user,receipt.planId);
  }
  history(user: InMemoryUserAccount, planId: string) {
    this.requirePlan(user, planId);
    return this.store.select('guidancePlanRevisions', { planId: planId }).sort((a, b) => b.revision - a.revision).map(({requestKey:_key,inputHash:_hash,...row})=>row);
  }
  private requirePlan(user: InMemoryUserAccount, id: string) {
    const plan = this.store.find('diagnosticPlans', { id: id });
    if (!plan) throw new NotFoundException('计划不存在');
    this.students.assertCanAccessStudent(user, plan.studentId); return plan;
  }
  private baseVersion(plan: DiagnosticGuidancePlan) {
    return plan.baselineReportVersion ?? this.store.select('diagnosticReports', { sessionId: plan.baselineSessionId }).filter(r => r.createdAt <= plan.createdAt)
      .sort((a, b) => b.version - a.version)[0]?.version ?? 1;
  }
  private view(user: InMemoryUserAccount, plan: DiagnosticGuidancePlan): GuidancePlanView {
    const report = this.diagnostics.report(user, plan.baselineSessionId), version = this.baseVersion(plan);
    const changed = version !== (report.version ?? 1);
    const measurementRulesChanged = this.diagnostics.analysisCompatibility(report).requiresReanalysis;
    const baseline = this.diagnostics.requireSession(user, plan.baselineSessionId);
    const definitionChangedActionIds = plan.actions.filter(action => this.diagnostics.changedPlanDefinitions(baseline, [action.atomId]).length).map(action => action.id);
    const definitionUnverifiedActionIds = baseline.atomSnapshots ? [] : plan.actions.map(action => action.id);
    const definitionIssues = [...definitionChangedActionIds, ...definitionUnverifiedActionIds];
    const controlledOriginal=plan.controlledBasis?this.store.select('diagnosticReports',{sessionId:plan.controlledBasis.sessionId}).sort((a,b)=>b.version-a.version)[0]:null;
    const controlledBasisChanged=!!plan.controlledBasis&&(!controlledOriginal||controlledOriginal.version!==plan.controlledBasis.reportVersion||controlledGuidanceReportFingerprint(controlledOriginal)!==plan.controlledBasis.reportFingerprint);
    return { ...plan, revision: plan.revision ?? 1, baselineReportVersion: version, impact: {
      needsReview: changed || measurementRulesChanged || definitionIssues.length > 0 || controlledBasisChanged, controlledBasisChanged, baselineReportVersion: version, currentReportVersion: report.version ?? 1,
      measurementRulesChanged, pendingReviewCount: report.pendingReviewCount,
      affectedActionIds: changed || measurementRulesChanged || controlledBasisChanged ? plan.actions.map(a => a.id) : definitionIssues,
      definitionChangedActionIds, definitionUnverifiedActionIds,
      message: controlledBasisChanged ? '作为条件指导依据的受控原报告已追加新版本。请核对支持与反证后另建计划，原版与已开始活动保留。' : definitionUnverifiedActionIds.length ? '历史计划未保存知识定义，暂不能核对新旧证据。请重新评测后建立新计划；已开始的练习可继续回看。' :
        definitionChangedActionIds.length ? '知识点的目标或测量条件已调整。请重新评测当前定义，再建立新指导计划；原计划和已开始练习保留。' :
        measurementRulesChanged ? '能力或题族计量方法已更新，或原依据无法核对。请先按保留的原始作答核对报告，再核对计划；方法变化不表示学习进步。' :
        changed ? '作为依据的评测已修订。请查看新证据，再确认或调整指导计划。' :
        report.pendingReviewCount ? `还有 ${report.pendingReviewCount} 条作答等待评分；当前指导按已有证据安排。` : '指导依据与当前评测版本一致。',
    } };
  }
  private saveRevision(plan: DiagnosticGuidancePlan, actorId: string, kind: GuidancePlanRevision['kind'], reason: string,
    receipt?: { requestKey?: string; inputHash: string }) {
    this.store.append('guidancePlanRevisions', { id: `${plan.id}:revision:${plan.revision ?? 1}`, planId: plan.id,
      revision: plan.revision ?? 1, kind, at: new Date().toISOString(), actorId, reason, snapshot: structuredClone(plan), ...receipt });
  }
  private command(user: InMemoryUserAccount, plan: DiagnosticGuidancePlan, kind: string,
    input: { expectedRevision?: number; requestKey?: string }) {
    const hash = inputHash(kind, input);
    if (input.requestKey) {
      const previous = this.store.find('guidancePlanRevisions', { planId: plan.id, actorId: user.id, requestKey: input.requestKey });
      if (previous) {
        if (previous.inputHash !== hash) throw new ConflictException('请求键已用于不同的计划操作');
        return { replay: true, receipt: { requestKey: input.requestKey, inputHash: hash } };
      }
    }
    if (input.expectedRevision === undefined && plan.revision !== undefined) throw new BadRequestException('请提供当前计划版本');
    if ((input.expectedRevision ?? 1) !== (plan.revision ?? 1)) throw new ConflictException('计划已调整，请刷新后再操作');
    return { replay: false, receipt: { requestKey: input.requestKey, inputHash: hash } };
  }
  private bump(plan: DiagnosticGuidancePlan, actorId: string, kind: GuidancePlanRevision['kind'], reason: string,
    receipt?: { requestKey?: string; inputHash: string }) {
    plan.revision = (plan.revision ?? 1) + 1;
    this.saveRevision(plan, actorId, kind, reason, receipt);
  }
  private preserveLegacy(plan: DiagnosticGuidancePlan, actorId: string) {
    for (const session of this.store.select('practiceSessions', { planId: plan.id }).filter(s => !s.actionSnapshot)) {
      const action = plan.actions.find(a => a.id === session.actionId);
      if (action) { session.actionSnapshot = structuredClone(action); session.planRevision = plan.revision ?? 1; session.snapshotOrigin = 'legacy_capture'; }
    }
    if (Boolean(this.store.find('guidancePlanRevisions', { planId: plan.id }))) return;
    plan.revision ??= 1; plan.baselineReportVersion ??= this.baseVersion(plan);
    this.saveRevision(plan, actorId, 'legacy', '历史计划首次纳入版本记录；此前变化不作追溯推断');
  }

  adjust(user: InMemoryUserAccount, planId: string, input: unknown) {
    const plan = this.requirePlan(user, planId);
    this.students.assertGuardian(user, plan.studentId);
    const data = validate(z.object({ ...versionedCommand, requestKey: z.string().min(8).max(180), reason: reasonSchema,
      minutesPerDay: z.number().int().min(5).max(60), acknowledgeReportVersion: z.number().int().positive(),
      actions: z.array(z.object({ actionId: z.string().max(180), minutes: z.number().int().min(1).max(60),
        activity: z.string().trim().min(5).max(2500) }).strict()).min(1).max(3) }).strict(), input);
    const command = this.command(user, plan, 'adjust', data);
    const result=()=>{const original=this.store.find('guidancePlanRevisions',{planId:plan.id,actorId:user.id,requestKey:data.requestKey});if(!original||original.inputHash!==inputHash('adjust',data))throw new ConflictException('原计划调整回执无法核对');return{...this.view(user,plan),adjustmentReceipt:{requestKey:data.requestKey,revision:original.revision}};};
    if(command.replay)return result();
    const impact = this.view(user, plan).impact;
    if(impact.controlledBasisChanged)throw new ConflictException('受控原因依据已变化，请核对新报告另建双来源计划；原依据不能被活动调整替换。');
    if (impact.definitionChangedActionIds?.length || impact.definitionUnverifiedActionIds?.length) throw new ConflictException('知识定义已变化或无法核对，修改活动不能替代重新评测，请建立新计划');
    if (impact.measurementRulesChanged) throw new ConflictException('请先重新分析原报告，再核对和调整指导活动');

    if (plan.status === 'completed') throw new BadRequestException('已结束计划保留为历史，请根据新的评测另建计划');
    const report = this.diagnostics.report(user, plan.baselineSessionId);
    if (data.acknowledgeReportVersion !== (report.version ?? 1)) throw new ConflictException('评测依据已变化，请重新查看报告');
    if (new Set(data.actions.map(a => a.actionId)).size !== data.actions.length || data.actions.length !== plan.actions.length ||
      data.actions.some(a => !plan.actions.some(old => old.id === a.actionId))) throw new BadRequestException('请为当前每个活动提供一次调整；更换知识目标需根据新评测另建计划');
    if (data.actions.reduce((sum, a) => sum + a.minutes, 0) !== data.minutesPerDay) throw new BadRequestException('活动时长之和需要等于每日预算');
    this.preserveLegacy(plan, user.id);
    plan.minutesPerDay = data.minutesPerDay; plan.baselineReportVersion = report.version ?? 1; plan.source = 'human';
    plan.baselineMeasurementVersion = reportMeasurementVersion(report); plan.baselineFamilyIdentityVersion = report.familyIdentityVersion;
    const active = report.hypotheses.filter(h => !['withdrawn', 'contradicted', 'resolved'].includes(h.status));
    plan.actions = data.actions.map(edit => {
      const old = plan.actions.find(a => a.id === edit.actionId)!;
      return { ...old, minutes: edit.minutes, activity: edit.activity,
        evidenceIds: report.estimates.find(e => e.atomId === old.atomId)?.evidenceIds ?? [],
        hypothesisId: plan.controlledBasis?.actionId===old.id?null:active.find(h => h.atomId === old.atomId || h.probeAtomIds.includes(old.atomId))?.id ?? null };
    });
    plan.evidenceIds = [...new Set(plan.actions.flatMap(a => a.evidenceIds))];
    plan.summary = `每天 ${data.minutesPerDay} 分钟，围绕 ${plan.actions.map(a => this.store.find('knowledgeAtoms', { id: a.atomId })?.name ?? a.title).join('、')} 执行已调整活动，并用独立新题复测验证。`;
    delete plan.retrospectiveReview;
    this.bump(plan, user.id, 'adjusted', data.reason, command.receipt);
    this.events.publish('guidance.adjusted', { planId, revision: plan.revision, baselineReportVersion: plan.baselineReportVersion, actorId: user.id });
    return result();
  }

  update(user: InMemoryUserAccount, planId: string, input: unknown) {
    const plan = this.requirePlan(user, planId);
    this.students.assertGuardian(user, plan.studentId);
    const data = validate(z.object({ ...versionedCommand, status: z.enum(['active', 'paused', 'completed']) }).strict(), input);
    const command=this.command(user,plan,'status',data);
    const result=()=>{const view=this.view(user,plan);if(!data.requestKey)return view;const saved=this.store.find('guidancePlanRevisions',{planId:plan.id,actorId:user.id,requestKey:data.requestKey});if(!saved||saved.kind!=='status'||saved.inputHash!==command.receipt.inputHash)throw new ConflictException('原指导操作回执无法核对');return{...view,operationReceipt:{planId:plan.id,kind:'status' as const,requestKey:data.requestKey,revision:saved.revision,command:structuredClone(data),status:saved.snapshot.status}};};
    if(command.replay)return result();
    const { status } = data;
    if (plan.status === 'completed') throw new BadRequestException('已结束计划不能重新启用，请根据新评测另建计划');
    if (status !== 'paused' && this.view(user, plan).impact.needsReview) throw new ConflictException('评测已修订，请先查看新依据并调整或确认计划');
    if (status === 'completed') {
      const pending = this.store.select('reviewTasks', { planId }).filter(item => item.status !== 'completed');
      if (!Boolean(this.store.find('reviewTasks', { planId: planId })) || pending.length) throw new BadRequestException('完成复测并复盘后再结束计划');
      if (plan.retrospectiveReview?.fingerprint !== this.retrospective(user, planId).fingerprint) throw new BadRequestException('请先确认当前版本的前后证据复盘');
    }
    this.preserveLegacy(plan, user.id);
    if (status === 'active') {
      for (const other of this.store.select('diagnosticPlans', { studentId: plan.studentId, subject: plan.subject, status: 'active' })) if (other.id !== plan.id) {
        this.preserveLegacy(other, user.id); other.status = 'paused'; this.bump(other, user.id, 'status', '启用另一指导计划后暂停本计划');
      }
      plan.activatedAt ??= new Date().toISOString();
      for (const action of plan.actions) for (const intervalDays of [1, 3, 7, 14]) {
        const id = `review:${plan.id}:${action.atomId}:${intervalDays}`;
        if (!Boolean(this.store.find('reviewTasks', { id: id }))) this.store.append('reviewTasks', { id, planId: plan.id,
          studentId: plan.studentId, subject: plan.subject, atomId: action.atomId, intervalDays,
          dueAt: new Date(Date.parse(plan.activatedAt) + intervalDays * 86_400_000).toISOString(), status: 'pending', sessionId: null,
          earliestDueAt: new Date(Date.parse(plan.activatedAt) + intervalDays * 86_400_000).toISOString(),
          planRevision: (plan.revision ?? 1) + 1, baselineReportVersion: this.baseVersion(plan), scheduleRevision: 1 });
      }
    }
    plan.status = status;
    this.bump(plan, user.id, 'status', { active: '确认并启用指导计划', paused: '暂停指导计划', completed: '确认复盘并结束指导计划' }[status], command.receipt);
    this.events.publish('guidance.status_changed', { planId, status, actorId: user.id });
    return result();
  }

  reviews(user: InMemoryUserAccount, studentId: string, subject: Subject) {
    this.students.assertCanAccessStudent(user, studentId);
    const active = new Set(this.store.select('diagnosticPlans', { studentId, subject, status: 'active' }).map((item) => item.id));
    return this.reviewViews(this.store.select('reviewTasks', { studentId, subject }).filter(item => active.has(item.planId)));
  }

  planReviews(user: InMemoryUserAccount, planId: string) {
    this.requirePlan(user, planId);
    return this.reviewViews(this.store.select('reviewTasks', { planId: planId }));
  }

  private reviewViews(tasks: typeof this.store.reviewTasks) {
    return [...tasks]
      .sort((a, b) => a.dueAt.localeCompare(b.dueAt)).map((item) => ({ ...item, due: Date.parse(item.dueAt) <= Date.now(),
        atomName: this.store.find('knowledgeAtoms', { id: item.atomId })?.name ?? item.atomId,retentionReadiness:this.retentionReadiness(item) }));
  }

  reschedule(user: InMemoryUserAccount, reviewId: string, input: unknown) {
    const task = this.store.find('reviewTasks', { id: reviewId });
    if (!task) throw new NotFoundException('复测任务不存在');
    const plan = this.requirePlan(user, task.planId);
    this.students.assertGuardian(user, plan.studentId);
    const data = validate(z.object({ expectedPlanRevision: z.number().int().positive(), expectedScheduleRevision: z.number().int().positive(),
      requestKey: z.string().min(8).max(180), dueAt: z.string().datetime({ offset: true }), reason: reasonSchema }).strict(), input);
    const hash = inputHash('reschedule', data), previous = task.scheduleHistory?.find(h => h.actorId === user.id && h.requestKey === data.requestKey);
    if (previous) { if (previous.inputHash !== hash) throw new ConflictException('请求键已用于不同的复测安排'); return task; }
    if (data.expectedPlanRevision !== (plan.revision ?? 1) || data.expectedScheduleRevision !== (task.scheduleRevision ?? 1)) throw new ConflictException('计划或复测时间已调整，请刷新后重试');
    if (task.status !== 'pending' || task.sessionId) throw new BadRequestException('已开始的复测保留原安排，请完成或查看该次评测');
    if (plan.status === 'completed') throw new BadRequestException('已结束计划的安排保留为历史');
    const at = Date.parse(data.dueAt), earliest = task.earliestDueAt ?? task.dueAt;
    if (at <= Date.now() || at < Date.parse(earliest) || at > Date.now() + 90 * 86_400_000) throw new BadRequestException('请选择未来 90 天内的时间，且不能早于原定测量间隔');
    const nextDue = new Date(at).toISOString(), version = (task.scheduleRevision ?? 1) + 1;
    task.scheduleHistory ??= [];
    task.scheduleHistory.push({ revision: version, previousDueAt: task.dueAt, dueAt: nextDue, reason: data.reason,
      actorId: user.id, at: new Date().toISOString(), requestKey: data.requestKey, inputHash: hash });
    task.earliestDueAt = earliest; task.dueAt = nextDue; task.scheduleRevision = version;
    this.events.publish('guidance.review_rescheduled', { reviewId, planId: plan.id, scheduleRevision: version, actorId: user.id });
    return task;
  }

  private retentionReadiness(item: import('@study-agent/contracts').ReviewTask){const plan=this.store.find('diagnosticPlans',{id:item.planId}),baseline=plan&&this.store.find('diagnosticSessions',{id:plan.baselineSessionId});return plan&&baseline?this.retention.reviewReadiness(item,{status:plan.status},baseline,this.diagnostics.effectiveResponses(item.studentId,item.subject)):undefined;}

  startReview(user: InMemoryUserAccount, reviewId: string) {
    const task = this.store.find('reviewTasks', { id: reviewId });
    if (!task) throw new NotFoundException('复测任务不存在');
    this.students.assertCanAccessStudent(user, task.studentId);
    const plan = this.store.find('diagnosticPlans', { id: task.planId });
    if (task.sessionId) return this.diagnostics.sessionView(user, task.sessionId);
    if (!plan || plan.status !== 'active') throw new BadRequestException('请先启用指导计划');
    if (this.view(user, plan).impact.needsReview) throw new ConflictException('评测依据已修订，请先确认指导计划再开始新的复测');
    if (Date.parse(task.dueAt) > Date.now()) throw new BadRequestException('复测尚未到期；如需立即检查，请开始验证评测');
    const baseline = this.diagnostics.requireSession(user, plan.baselineSessionId);
    return this.diagnostics.start(user, { studentId: task.studentId, subject: task.subject, intent: 'retest',
      targetAtomIds: [task.atomId], maxItems: 4, includePrerequisites: !baseline.teachingOrigin, reviewTaskId: task.id }, baseline.scopeSnapshot);
  }

  retrospective(user: InMemoryUserAccount, planId: string) {
    const plan = this.store.find('diagnosticPlans', { id: planId });
    if (!plan) throw new NotFoundException('计划不存在');
    this.students.assertCanAccessStudent(user, plan.studentId);
    const raw = this.diagnostics.effectiveResponses(plan.studentId, plan.subject);
    const baseline = this.diagnostics.requireSession(user, plan.baselineSessionId), atoms = this.diagnostics.definitionsForSession(baseline);
    const linkedReviewIds = new Set(this.store.select('reviewTasks', { planId: planId }).map(t => t.id));
    const sessions = this.store.select('diagnosticSessions', { studentId: plan.studentId, subject: plan.subject }).filter((item) =>
      item.status === 'completed' && item.id !== plan.baselineSessionId &&
      (item.planId === planId || (item.reviewTaskId && linkedReviewIds.has(item.reviewTaskId))));
    const relevant = raw.filter(item => item.sessionId === baseline.id || sessions.some(session => session.id === item.sessionId));
    const compatibility = this.diagnostics.definitionEvidence(atoms, relevant, plan.studentId, !!baseline.atomSnapshots);
    const all = compatibility.compatible;
    const before = all.filter((item) => item.sessionId === plan.baselineSessionId);
    const after = all.filter((item) => sessions.some((session) => session.id === item.sessionId) && !before.some((baseline) => baseline.questionId === item.questionId));
    const mappings = this.diagnostics.allMappings(plan.studentId,all);
    // A delayed observation is labelled retention for mastery, but still measures its
    // original skill using a frozen response scale. Compare only matching scales.
    const comparisonKey = (r: typeof all[number]) => {
      const sourceSession = this.store.find('diagnosticSessions', { id: r.sessionId });
      const snapshot = sourceSession?.questionSnapshots.find(q => q.id === r.questionId);
      const schema = snapshot?.answerSchema as { mode?: string; gradingConfig?: unknown } | undefined;
      const dimension = mappings.get(`${r.itemId}@${r.mappingVersion}`)?.dimension ?? r.dimension;
      return inputHash('comparison-scale-v1', { atomId: r.atomId, dimension, mode: schema?.mode, gradingConfig: schema?.gradingConfig ?? {} });
    };
    const independent = after.filter(r => r.disposition === 'answered' && r.status === 'scored' && r.score !== null && !r.hintLevel && !r.priorExposure);
    const followupSessionIds = [...new Set(independent.map(r => r.sessionId))];
    const fingerprint = inputHash('retrospective-v2', { planId, measurementVersion: MEASUREMENT_VERSION,
      familyIdentityVersion: FAMILY_IDENTITY_VERSION, actions: plan.actions.map(a => [a.id, a.atomId]),
      reportVersion: this.diagnostics.report(user, plan.baselineSessionId).version ?? 1,
      sessions: sessions.map(s => [s.id, this.diagnostics.report(user, s.id).version ?? 1]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      definitionContext: { baseline: baseline.atomSnapshots?.map(atom => [atom.id, atom.objective, atom.successCriterion, atom.prerequisiteIds]),
        incompatible: compatibility.incompatibleEvidenceIds, unverified: compatibility.unverifiedEvidenceIds },
      evidence: [...before, ...after].map(r => [r.id, r.score, r.status, r.disposition, r.priorExposure, r.dimension, r.hintLevel, r.retentionDelayDays,r.retentionEvidence?.fingerprint??null, comparisonKey(r)]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))) });
    return { planId, baselineSessionId: plan.baselineSessionId, followupSessionIds, independentFollowupCount: independent.length, fingerprint,
      measurementContext: { measurementVersion: MEASUREMENT_VERSION, familyIdentityVersion: FAMILY_IDENTITY_VERSION,
        notice: '前后估计都按同一套当前能力与题族规则从原始实际作答重新计算；自述不计量，历史报告数值不直接相减，规则更新不表示学习改善。' },
      practiceSessionIds: this.store.select('practiceSessions', { planId: planId }).map(s => s.id),
      reviewed: plan.retrospectiveReview?.fingerprint === fingerprint,
      definitionCompatibility: { incompatibleEvidenceIds: compatibility.incompatibleEvidenceIds, unverifiedEvidenceIds: compatibility.unverifiedEvidenceIds },
      comparisons: plan.actions.map((action) => {
        const atom = atoms.find(atom => atom.id === action.atomId)!;
        const pre = before.filter((item) => item.atomId === atom.id), post = after.filter((item) => item.atomId === atom.id);
        const sharedScales = new Set(pre.map(comparisonKey).filter(key => post.some(item => comparisonKey(item) === key)));
        const preComparable = pre.filter(item => sharedScales.has(comparisonKey(item)));
        const postComparable = post.filter(item => sharedScales.has(comparisonKey(item)));
        const beforeEstimate = estimateMastery(atom, weightedEvidence(preComparable, mappings, new Date()));
        const afterEstimate = estimateMastery(atom, weightedEvidence(postComparable, mappings, new Date()));
        const sufficient = beforeEstimate.effectiveSamples >= 3 && afterEstimate.effectiveSamples >= 3 &&
          beforeEstimate.independentFamilies >= 2 && afterEstimate.independentFamilies >= 2;
        const incompatiblePost = raw.some(item => item.atomId === atom.id && sessions.some(session => session.id === item.sessionId) &&
          (compatibility.incompatibleEvidenceIds.includes(item.id) || compatibility.unverifiedEvidenceIds.includes(item.id)));
        const outcome = !post.length ? incompatiblePost ? 'different_definitions' : 'awaiting_retest' : !sharedScales.size ? 'different_dimensions' : !sufficient ? 'insufficient' :
          afterEstimate.lower! > beforeEstimate.upper! ? 'improved' : afterEstimate.upper! < beforeEstimate.lower! ? 'declined' : 'uncertain';
        return { atomId: atom.id, atomName: atom.name, before: beforeEstimate, after: afterEstimate, outcome,
          retentionSamples: post.filter((item) => item.disposition === 'answered' && item.status === 'scored' && item.score !== null &&
            !item.hintLevel && !item.priorExposure && isIndependentRetention(item)).length,
          note: outcome === 'improved' ? '观察到可比表现改善；仍需继续检查迁移与保持，不能据此证明单一干预因果。' : '证据量、测量维度或区间尚不足以确定改善，继续验证。' };
      }) };
  }

  acknowledgeRetrospective(user: InMemoryUserAccount, planId: string, input: unknown) {
    const plan = this.requirePlan(user, planId);
    this.students.assertGuardian(user, plan.studentId);
    const data = validate(z.object({ ...versionedCommand, requestKey: z.string().min(8).max(180),
      fingerprint: z.string().regex(/^[a-f0-9]{64}$/), reason: reasonSchema }).strict(), input);
    const command=this.command(user,plan,'retrospective',data);
    const result=()=>{const view=this.view(user,plan);if(!data.requestKey)return view;const saved=this.store.find('guidancePlanRevisions',{planId:plan.id,actorId:user.id,requestKey:data.requestKey});if(!saved||saved.kind!=='retrospective'||saved.inputHash!==command.receipt.inputHash)throw new ConflictException('原指导操作回执无法核对');return{...view,operationReceipt:{planId:plan.id,kind:'retrospective' as const,requestKey:data.requestKey,revision:saved.revision,command:structuredClone(data),status:saved.snapshot.status}};};
    if(command.replay)return result();
    if (plan.status === 'completed') throw new BadRequestException('已结束计划的复盘保留为历史');
    if (this.view(user, plan).impact.needsReview) throw new ConflictException('请先核对修订后的评测依据');
    const current = this.retrospective(user, planId);
    if (data.fingerprint !== current.fingerprint) throw new ConflictException('前后证据已变化，请重新查看复盘');
    if (!current.followupSessionIds.length) throw new BadRequestException('还没有独立新题后测，请先完成验证或间隔复测');
    this.preserveLegacy(plan, user.id);
    plan.retrospectiveReview = { fingerprint: current.fingerprint, reviewedAt: new Date().toISOString(), actorId: user.id, note: data.reason };
    this.bump(plan, user.id, 'retrospective', data.reason, command.receipt);
    this.events.publish('guidance.retrospective_reviewed', { planId, revision: plan.revision, fingerprint: current.fingerprint, actorId: user.id });
    return result();
  }
}
