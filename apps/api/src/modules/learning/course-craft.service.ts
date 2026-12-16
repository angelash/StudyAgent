import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { courseCraftStartSchema, courseCraftAnswerSchema, courseCraftControlSchema, type CourseCraftView } from '@study-agent/contracts';
import { InMemoryStoreService, type InMemoryUserAccount, type InMemoryAuthSession } from '../../infrastructure/in-memory-store.service';
import { StudentsService } from '../students/students.service';
import { XiaojiuChatService } from '../ai/xiaojiu-chat.service';
import { XiaojiuModelsService } from '../ai/xiaojiu-models.service';
import { validate } from '../../common/validation';
import { captureWhiteboardActorAuthorization } from './topic-whiteboard-access';
import { generationDigest, newCourseGeneration } from './source-course-pipeline';
import { sourceDigest, type SourceCourseRecord } from './source-course-content';
import { materialVersion } from './source-course-selection';
import { craftSourceTitle, craftTaskKind, courseCraftPublic, type CourseCraftRecord } from './course-craft-record';
import { DiagnosticsService } from '../diagnostics/diagnostics.service';
import { craftDiagnosisCurrent, readCraftDiagnosis, learnerResults } from './course-craft-diagnosis';
import { captureOutline, craftBlueprint, outlineRevisionSchema, restoreOutline } from './course-craft-outline';

import type { AuthenticatedRequest } from '../../common/auth.guard';
import { assertTeachingVersion, isTeachingPortalModel, teachingCourseUncertain, teachingSelection } from '../ai/teaching-portal-project';
import { courseProjectLink } from '../ai/teaching-portal-course';
import { desktopProjectView } from '../ai/desktop-project-view';
import { authorizeCraftTask, confirmCraftProject, checkCraftProject, checkCraftTask } from './course-craft-project';
import { ClassroomService } from './classroom.service';
import { checkPreviewInputs, craftPreview, lessonDigest, receiptKind, validateCourseCheckpoint } from './course-craft-preview';

const uncertainMessage = '小九可能已收到这次任务，无法确认结果。请先在小九核对项目会话，如仍需建课，请另起一个学习主题。';

function uncertainProject(row: CourseCraftRecord, code?: string | null) {
  return isTeachingPortalModel(row.modelId) && (code === 'assistant_portal_uncertain' ||
    Boolean(row.projectVersion && teachingCourseUncertain(row.projectVersion, row.id)));
}

function publicFailure(code?:string|null) {
  if (code === 'assistant_portal_failed' || code === 'assistant_portal_uncertain') return code;
  return code && /^(?:gateway_(?:client|model|rate|timeout|upstream|invalid_output)|assistant_api_(?:rejected|rate_limited|configuration|timeout|unavailable|invalid_output))$/.test(code)
    ? code : undefined;
}

export function craftAuthority(store:InMemoryStoreService,students:StudentsService,row:CourseCraftRecord) {
  const user=store.find('users',{id:row.ownerUserId,status:'active',role:row.authorization.role}),session=store.find('sessions',{userId:row.ownerUserId,tokenHash:row.authorization.sessionTokenHash});
  if(!user||!session||generationDigest(captureWhiteboardActorAuthorization(store,students,user,row.studentId,session))!==generationDigest(row.authorization))throw new ForbiddenException('原课程生成授权已变化，请重新登录后明确重试。');
  if(user.role==='student'&&row.studentId&&store.find('diagnosticSessions',{studentId:row.studentId,status:['in_progress','paused']}))throw new ConflictException('请先完成当前评测，再继续生成课程。');
  checkCraftProject(store, user, row);
  return user;
}
@Injectable()
export class CourseCraftService {
  constructor(private readonly store:InMemoryStoreService,private readonly students:StudentsService,private readonly chat:XiaojiuChatService,
    private readonly models:XiaojiuModelsService,private readonly diagnostics:DiagnosticsService,private readonly classroom:ClassroomService){}
  private diagnosis(user: InMemoryUserAccount, row: CourseCraftRecord) {
    // A linked learner controls local ownership and output safeguards, never the project input.
    return isTeachingPortalModel(row.modelId) ? null : readCraftDiagnosis(this.diagnostics, user, row.studentId, row.subject);
  }
  private record(user:InMemoryUserAccount,id:string){const row=this.store.find('courseCraftRuns',{id,ownerUserId:user.id});if(!row)throw new NotFoundException('这次课程生成不存在或无法访问');if(row.studentId)this.students.assertCanAccessStudent(user,row.studentId);return row;}
  private async view(row:CourseCraftRecord):Promise<CourseCraftView>{const result=courseCraftPublic(row),task=await this.store.tasks.get(row.taskId);
    let errorCode = task?.errorCode;
    if(!['building','completed','cancelled'].includes(row.status)&&task&&['failed','cancelled'].includes(task.state)) {
      result.status=task.state==='failed'?'failed':'cancelled';
      result.error=task.state==='failed'?'这次生成未完成，已保存来源和进度。可以重试。':null;
      if (result.status==='failed') result.errorCode=publicFailure(task.errorCode);
    }
    if (row.courseId) {
      const course = this.store.find('sourceCourses', { id: row.courseId, ownerUserId: row.ownerUserId });
      if (course && course.studentId === row.studentId && course.subject === row.subject && course.craft?.runId === row.id) {
        const work = course.taskId ? await this.store.tasks.get(course.taskId) : null;
        errorCode = work?.errorCode;
        result.status = ['ready','active','archived'].includes(course.status) ? 'completed' :
          course.status === 'cancelled' || work?.state === 'cancelled' ? 'cancelled' : work?.state === 'failed' ? 'failed' : 'building';
        const outline = course.generation?.outline;
        if (!course.craft.outlineConfirmed && outline && result.status !== 'cancelled' && result.status !== 'failed') {
          result.status = 'awaiting_blueprint';
          const fingerprint = generationDigest(outline);
          result.blueprint = craftDiagnosisCurrent(this.store, course)
            ? { ...craftBlueprint(course, row.sourceMode === 'topic'), ...learnerResults(course.craft.diagnosis) }
            : { fingerprint, needsReplan: true, title: '需要重新规划', overview: '原蓝图参考的学习范围已变化或无法核对。', scopeNote: '', lessons: [] };
        }
        const parked = result.status === 'building' && course.status === 'queued' && course.craft.outlineConfirmed === true &&
          work?.state === 'succeeded' && work.payload.through !== undefined;
        if (parked) result.status = 'lesson_ready';
        if (result.status !== 'completed') result.preview = craftPreview(this.store,course,work,parked);
        if (result.status === 'failed') {
          result.error = '课程编写暂未完成，已写课时保留。可以从断点重试。';
          result.errorCode = publicFailure(work?.errorCode);
        }
      }
    }
    if ((result.status === 'failed' || result.status === 'cancelled') && uncertainProject(row, errorCode)) {
      result.errorCode = 'assistant_portal_uncertain';
      result.error = uncertainMessage;
    }
    const version = row.projectVersion;
    if (isTeachingPortalModel(row.modelId) && version) {
      const project = await desktopProjectView(row.authorization.role, row.desktopModelId,
        () => assertTeachingVersion(row.ownerUserId, version), () => courseProjectLink(version, row.id));
      Object.assign(result, project);
    }
    return result;
  }
  async list(user: InMemoryUserAccount, input: unknown = {}) {
    const query = validate(z.object({ studentId: z.string().min(1).max(180).optional(),
      subject: z.enum(['math','chinese','english','chemistry']).optional(), audience: z.literal('self').optional() })
      .strict().refine(v => Boolean(v.studentId) === Boolean(v.subject) && !(v.studentId && v.audience)), input);
    if (query.studentId) this.students.assertCanAccessStudent(user, query.studentId);
    const rows = this.store.select('courseCraftRuns', { ownerUserId: user.id }).filter(row => {
      if (query.studentId) return row.studentId === query.studentId && row.subject === query.subject;
      if (!row.studentId) return user.role !== 'student';
      if (query.audience) return false;
      try { this.students.assertCanAccessStudent(user, row.studentId); return true; }
      catch (error) { if (error instanceof ForbiddenException) return false; throw error; }
    });
    return Promise.all(rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 30).map(row => this.view(row)));
  }
  async get(user:InMemoryUserAccount,id:string){return this.view(this.record(user,id));}
  async start(user:InMemoryUserAccount,input:unknown,session:InMemoryAuthSession,request?:AuthenticatedRequest){
    const command=validate(courseCraftStartSchema,input),hash=generationDigest({...command,requestKey:undefined});
    return this.store.transaction(async()=>{
      confirmCraftProject(this.store, user, session, request, command.modelId, command.studentId ?? null);
      const previous=this.store.find('courseCraftRuns',{ownerUserId:user.id,requestKey:command.requestKey});if(previous){this.record(user,previous.id);if(previous.requestHash!==hash)throw new ConflictException('这个请求已用于其他主题或模型');return this.view(previous);}
      const project = isTeachingPortalModel(command.modelId) ? teachingSelection(user.id, command.desktopModelId) : null;
      if(!project && !this.chat.enabled)throw new ServiceUnavailableException('请先连接小九AI模型后再生成课程。');
      const model = project ?? this.models.resolve(command.modelId);
      const authorization=captureWhiteboardActorAuthorization(this.store,this.students,user,command.studentId??null,session),now=new Date().toISOString();
      if(user.role==='student'&&command.studentId&&this.store.find('diagnosticSessions',{studentId:command.studentId,status:['in_progress','paused']}))throw new ConflictException('请先完成当前评测，再生成课程。');
      const row:CourseCraftRecord={id:this.store.nextId('course_craft'),ownerUserId:user.id,studentId:command.studentId??null,subject:command.subject??null,prompt:command.prompt,modelId:model.id,modelName:model.label,
        ...(project ? { projectVersion: project.version, sourceMode: command.sourceMode ?? 'search' } : {}),
        ...(command.desktopModelId ? { desktopModelId: command.desktopModelId } : {}),
        requestKey:command.requestKey,requestHash:hash,authorization,revision:0,taskId:this.store.nextId('task'),status:'queued',title:null,overview:null,
        sources:[],questions:[],answers:null,scale:command.scale ?? null,courseId:null,createdAt:now,updatedAt:now,commands:[]};
      authorizeCraftTask(row, row.taskId);
      this.store.append('courseCraftRuns',row);
      await this.store.enqueueTask({id:row.taskId,kind:craftTaskKind,ownerUserId:user.id,requestKey:'craft:'+row.id,payloadHash:hash,payload:{runId:row.id},createdAt:now,
        maxAttempts: isTeachingPortalModel(row.modelId) ? 1 : 2 });
      return this.view(row);
    });}
  async answer(user:InMemoryUserAccount,id:string,input:unknown,session:InMemoryAuthSession,request?:AuthenticatedRequest){
    const command=validate(courseCraftAnswerSchema,input),hash=generationDigest({...command,requestKey:undefined});
    return this.store.transaction(async()=>{
      const row=this.record(user,id);
      confirmCraftProject(this.store, user, session, request, row.modelId, row.studentId);
      const previous=row.commands.find(v=>v.key===command.requestKey);if(previous){if(previous.hash!==hash||previous.kind!=='answer')throw new ConflictException('原回答请求已用于其他内容');return this.view(row);}
      row.authorization=captureWhiteboardActorAuthorization(this.store,this.students,user,row.studentId,session);craftAuthority(this.store,this.students,row);if(row.revision!==command.expectedRevision||row.status!=='awaiting_answers'||row.courseId)throw new ConflictException('当前问题已更新，请读取原任务后继续');
      if(new Set(command.answers.map(a=>a.questionId)).size!==row.questions.length||command.answers.length!==row.questions.length)throw new BadRequestException('请回答或跳过每个问题');
      for(const answer of command.answers){const question=row.questions.find(q=>q.id===answer.questionId);if(!question||answer.selected.some(id=>!question.options.some(o=>o.id===id))||new Set(answer.selected).size!==answer.selected.length||question.kind==='single'&&answer.selected.length>1||question.kind==='text'&&answer.selected.length||answer.skipped&&(answer.selected.length||answer.text)||!answer.skipped&&!answer.selected.length&&!answer.text)throw new BadRequestException('请核对回答选项，或明确跳过该问题');}
      if (row.scale === 'single' && command.scale !== 'single') throw new BadRequestException('已选择单节短课，请按一节课继续。');
      row.authorization=captureWhiteboardActorAuthorization(this.store,this.students,user,row.studentId,session);row.answers=structuredClone(command.answers);row.scale=command.scale;
      const now=new Date().toISOString(),minutes=15,goal=(row.overview??row.prompt).slice(0,1000),maxLessons={single:1,brief:20,standard:50,deep:60}[command.scale];
      // The original topic is a statement of intent, never textbook evidence.
      const topic = row.sourceMode === 'topic';
      const notice = topic ? '用户学习主题' : '网络检索摘要';
      const materialId=this.store.nextId('source_text'),
        pages=row.sources.map((source,index)=>({page:index+1,text:source.content})),
        material={id:materialId,ownerUserId:user.id,studentId:row.studentId,subject:row.subject,kind:'text' as const,
          title:(row.title??row.prompt).slice(0,169)+' · '+notice,filename:topic?'user-topic.txt':'research-excerpts.txt',
          sha256:sourceDigest(pages),byteSize:Buffer.byteLength(JSON.stringify(pages)),pageCount:pages.length,pages,status:'ready' as const,hasPageImages:false,createdAt:now,updatedAt:now};
      this.store.append('studioSourceMaterials',material);const version=materialVersion(material);
      const course:SourceCourseRecord={id:this.store.nextId('source_course'),ownerUserId:user.id,studentId:row.studentId,subject:row.subject,audience:'按用户主题指定的学习者；档案年级与课程年级分开',targetGoals:[],
        input:{title:(row.title??row.prompt).slice(0,180),goal,language:'zh-CN',minutesPerSession:minutes,modelId:row.modelId,targetAtomIds:[]},
        sources:row.sources.map((source,index)=>({key:'src-1-'+(index+1),materialId,page:index+1,title:craftSourceTitle(source),kind:'text',text:source.content,blocks:[],sha256:material.sha256,version,fingerprint:sourceDigest(pages[index]),structureReviewRequired:false})),
        craft:{runId:row.id,maxLessons,authorization:structuredClone(row.authorization),prompt:row.prompt,answers:structuredClone(command.answers),
          questions:structuredClone(row.questions),scale:command.scale,sources:structuredClone(row.sources),
          diagnosis:this.diagnosis(user, row)},
        revision:0,status:'queued',taskId:this.store.nextId('task'),result:null,originalResult:null,edits:[],fingerprint:null,modelName:row.modelName,confirmedAt:null,createdAt:now,updatedAt:now,requests:[]};
      course.generation=newCourseGeneration(course,'creation');this.store.append('sourceCourses',course);
      authorizeCraftTask(row, course.taskId!);
      await this.store.enqueueTask({id:course.taskId!,kind:'learning.source-course.generate',ownerUserId:user.id,requestKey:'craft-course:'+row.id,payloadHash:sourceDigest({courseId:course.id}),payload:{courseId:course.id},createdAt:now,
        maxAttempts: isTeachingPortalModel(row.modelId) ? 1 : 2 });

      row.courseId=course.id;row.status='building';row.revision++;row.updatedAt=now;row.commands.push({key:command.requestKey,hash,kind:'answer'});return this.view(row);
    });}
  async reviseOutline(user:InMemoryUserAccount,id:string,input:unknown,session:InMemoryAuthSession,request?:AuthenticatedRequest){
    const command = validate(outlineRevisionSchema, input), hash = generationDigest({ ...command, requestKey: undefined });
    return this.store.transaction(async()=>{
      const row=this.record(user,id);
      confirmCraftProject(this.store, user, session, request, row.modelId, row.studentId);
      const previous=row.commands.find(v=>v.key===command.requestKey);if(previous){if(previous.kind!=='revise-outline'||previous.hash!==hash)throw new ConflictException('原调整请求已用于其他内容');return this.view(row);}
      row.authorization=captureWhiteboardActorAuthorization(this.store,this.students,user,row.studentId,session);craftAuthority(this.store,this.students,row);const course=row.courseId?this.store.find('sourceCourses',{id:row.courseId,ownerUserId:user.id}):null;
      if(row.revision!==command.expectedRevision||!course?.craft||course.status==='cancelled'||course.craft.outlineConfirmed||!course.generation?.outline||generationDigest(course.generation.outline)!==command.fingerprint)throw new ConflictException('蓝图已更新，请重新读取');
      const old=course.taskId?await this.store.tasks.get(course.taskId):null;if(old?.state!=='succeeded')throw new ConflictException('请等待当前蓝图保存完成');
      if (course.craft.runId !== row.id || course.studentId !== row.studentId || course.subject !== row.subject ||
        course.generation.lessons.length || old.ownerUserId !== row.ownerUserId || old.payload.courseId !== course.id) {
        throw new ConflictException('课程与蓝图不匹配，请重新读取。');
      }
      if ('action' in command && !craftDiagnosisCurrent(this.store, course)) {
        throw new ConflictException('学习范围已变化，请先按当前范围重新规划整门课程。');
      }
      try { validateCourseCheckpoint(this.store, course); }
      catch { throw new ConflictException('无法核对原蓝图，已停止调整。'); }
      course.craft.authorization = structuredClone(row.authorization);
      if ('action' in command && command.action === 'undo') {
        restoreOutline(course, command.previousFingerprint);
        try { validateCourseCheckpoint(this.store, course); }
        catch { throw new ConflictException('上一版蓝图未通过当前检查。'); }
        row.revision++;
        row.updatedAt = course.updatedAt;
        row.commands.push({ key: command.requestKey, hash, kind: 'revise-outline' });
        return this.view(row);
      }
      captureOutline(course, command);
      if (!('action' in command)) course.craft.diagnosis = this.diagnosis(user, row);
      course.generation = newCourseGeneration(course, 'creation');
      course.taskId = this.store.nextId('task');
      course.status = 'queued';
      const now = new Date().toISOString();
      authorizeCraftTask(row, course.taskId);
      await this.store.enqueueTask({id:course.taskId,kind:'learning.source-course.generate',ownerUserId:user.id,
        requestKey:'craft-outline:'+row.id+':'+course.craft.adjustments!.length,payloadHash:sourceDigest({courseId:course.id}),payload:{courseId:course.id},createdAt:now,
        maxAttempts: isTeachingPortalModel(row.modelId) ? 1 : 2 });
      row.revision++;row.status='building';row.updatedAt=now;row.commands.push({key:command.requestKey,hash,kind:'revise-outline'});return this.view(row);
    });}
  async confirmOutline(user:InMemoryUserAccount,id:string,input:unknown,session:InMemoryAuthSession,request?:AuthenticatedRequest){
    const command=validate(courseCraftControlSchema.extend({fingerprint:z.string().regex(/^[a-f0-9]{64}$/),
      delivery:z.enum(['first','all']).optional()}),input),hash=generationDigest({...command,requestKey:undefined});
    return this.store.transaction(async()=>{
      const row=this.record(user,id);
      confirmCraftProject(this.store, user, session, request, row.modelId, row.studentId);
      const previous=row.commands.find(v=>v.key===command.requestKey);if(previous){if(previous.kind!=='outline'||previous.hash!==hash)throw new ConflictException('原确认请求已用于其他操作');return this.view(row);}
      row.authorization=captureWhiteboardActorAuthorization(this.store,this.students,user,row.studentId,session);craftAuthority(this.store,this.students,row);const course=row.courseId?this.store.find('sourceCourses',{id:row.courseId,ownerUserId:user.id}):null;
      if(row.revision!==command.expectedRevision||!course?.craft||course.status==='cancelled'||course.craft.outlineConfirmed||!course.generation?.outline||generationDigest(course.generation.outline)!==command.fingerprint)throw new ConflictException('课程蓝图已更新，请重新读取后确认');
      const task=course.taskId?await this.store.tasks.get(course.taskId):null;if(task?.state!=='succeeded')throw new ConflictException('请等待蓝图保存完成');
      if (!craftDiagnosisCurrent(this.store, course))
        throw new ConflictException('原蓝图参考的学习范围已变化，请按当前范围重新规划');
      course.craft.outlineConfirmed=true;course.craft.authorization=structuredClone(row.authorization);course.taskId=this.store.nextId('task');course.status='queued';const now=new Date().toISOString();
      authorizeCraftTask(row, course.taskId);
      if (command.delivery === 'first') checkPreviewInputs(this.store,course);
      const payload={courseId:course.id,...(command.delivery==='first'?{through:1}:{})};
      await this.store.enqueueTask({id:course.taskId,kind:'learning.source-course.generate',ownerUserId:user.id,requestKey:'craft-details:'+row.id,
        payloadHash:sourceDigest(payload),payload,createdAt:now,
        maxAttempts: isTeachingPortalModel(row.modelId) ? 1 : 2 });

      row.revision++;row.status='building';row.updatedAt=now;row.commands.push({key:command.requestKey,hash,kind:'outline'});return this.view(row);
    });}
  async previewAction(user: InMemoryUserAccount, id: string, action: 'adopt-lesson'|'continue',
    input: unknown, session: InMemoryAuthSession, request?: AuthenticatedRequest) {
    const schema = courseCraftControlSchema.extend({fingerprint:z.string().regex(/^[a-f0-9]{64}$/)});
    const command = action === 'continue' ? validate(schema.extend({scope:z.enum(['next','all'])}),input) : validate(schema,input);
    const hash = generationDigest({...command,requestKey:undefined});
    return this.store.transaction(async () => {
      const row = this.record(user,id);
      confirmCraftProject(this.store,user,session,request,row.modelId,row.studentId);
      const previous = row.commands.find(v=>v.key===command.requestKey);
      if (previous) {
        if (previous.kind !== action || previous.hash !== hash) throw new ConflictException('请求标识已用于其他课时或操作');
        return this.view(row);
      }
      row.authorization = captureWhiteboardActorAuthorization(this.store,this.students,user,row.studentId,session);
      craftAuthority(this.store,this.students,row);
      const course = row.courseId && this.store.find('sourceCourses',{id:row.courseId,ownerUserId:user.id});
      if (row.revision !== command.expectedRevision || row.status !== 'building' || !course || !course.craft?.outlineConfirmed ||
        course.craft.runId !== row.id || course.studentId !== row.studentId || course.subject !== row.subject ||
        course.input.modelId !== row.modelId || course.status !== 'queued' || course.result || !course.taskId)
        throw new ConflictException('课程状态已变化，请重新读取课程进度。');
      const task = await this.store.tasks.get(course.taskId);
      if (!task || task.state !== 'succeeded' || task.kind !== 'learning.source-course.generate' ||
        task.payload.courseId !== course.id || task.ownerUserId !== user.id || task.payload.through === undefined)
        throw new ConflictException('请等待当前课时复核完成。');
      checkCraftTask(row,task);
      checkPreviewInputs(this.store,course);
      const preview = craftPreview(this.store,course,task,true);
      if (!preview || preview.blocked || preview.fingerprint !== command.fingerprint) throw new ConflictException('课时复核记录已变化，请重新核对。');
      const now = new Date().toISOString();
      if ('scope' in command) {
        if (uncertainProject(row,task.errorCode)) throw new ConflictException(uncertainMessage);
        if (!isTeachingPortalModel(row.modelId) && !this.chat.enabled) throw new ServiceUnavailableException('请先连接模型');
        course.craft.authorization = structuredClone(row.authorization);
        course.taskId = this.store.nextId('task');
        authorizeCraftTask(row,course.taskId);
        const payload = {courseId:course.id,through:command.scope === 'next' ? preview.reviewed + 1 : preview.planned};
        await this.store.enqueueTask({id:course.taskId,kind:'learning.source-course.generate',ownerUserId:user.id,
          requestKey:'craft-continue:'+row.id+':'+preview.reviewed,payloadHash:sourceDigest(payload),payload,createdAt:now,
          maxAttempts:isTeachingPortalModel(row.modelId) ? 1 : 2});
      } else {
        if (!preview.lesson) throw new ConflictException('这节课已采用或仍需要人工核查，不能重复采用。');
        const index = preview.reviewed - 1;
        course.requests.push({key:'craft-lesson:'+course.taskId,hash:lessonDigest(course,index),kind:receiptKind(index)});
        this.classroom.open(user,{sourceCourseId:course.id,lessonId:preview.lesson.id});
      }
      course.revision++;
      course.updatedAt = now;
      row.revision++;
      row.updatedAt = now;
      row.commands.push({key:command.requestKey,hash,kind:action});
      return this.view(row);
    });
  }
  async control(user:InMemoryUserAccount,id:string,action:'cancel'|'retry',input:unknown,session:InMemoryAuthSession,request?:AuthenticatedRequest){
    const command=validate(courseCraftControlSchema,input),hash=generationDigest({...command,requestKey:undefined});
    return this.store.transaction(async()=>{
      const row=this.record(user,id);
      if (action === 'retry') {
        confirmCraftProject(this.store, user, session, request, row.modelId, row.studentId);
        checkCraftProject(this.store, user, row);
      }
      const previous = row.commands.find(v => v.key === command.requestKey);
      if (previous) {
        if (previous.kind !== action || previous.hash !== hash) throw new ConflictException('原请求不能用于不同操作');
        return this.view(row);
      }
      if (row.revision !== command.expectedRevision) throw new ConflictException('任务已更新，请刷新');
      const course = row.courseId ? this.store.find('sourceCourses', { id: row.courseId, ownerUserId: user.id }) : null;
      const task = await this.store.tasks.get(course?.taskId ?? row.taskId);
      if (!task) throw new ConflictException('原任务不可用');

      if (action === 'retry') {
        row.authorization = captureWhiteboardActorAuthorization(this.store, this.students, user, row.studentId, session);
        craftAuthority(this.store, this.students, row);
        if (uncertainProject(row, task.errorCode)) throw new ConflictException(uncertainMessage);
        if (course && task.payload.through !== undefined) checkPreviewInputs(this.store,course);
        if (task.state === 'succeeded' && row.status === 'cancelled' && !row.courseId && row.questions.length &&
          row.sources.length && !row.answers) {
          // The questions are a completed checkpoint. No new provider request or queue generation is needed.
          row.status = 'awaiting_answers';
        } else if (task.state === 'succeeded' && course?.status === 'cancelled' && course.craft &&
          (!course.craft.outlineConfirmed || task.payload.through !== undefined)) {
          course.status = 'queued';
          course.craft.authorization = structuredClone(row.authorization);
          row.status = 'building';
        } else {
          if (!['failed', 'cancelled'].includes(task.state)) throw new ConflictException('只有失败或取消的任务可以重试');
          if (!isTeachingPortalModel(row.modelId) && !this.chat.enabled) throw new ServiceUnavailableException('请先连接模型');
          if (course?.craft) {
            course.craft.authorization = structuredClone(row.authorization);
            course.status = 'queued';
            if (!course.craft.outlineConfirmed && !craftDiagnosisCurrent(this.store, course)) {
              delete course.craft.nodeRevision;
              course.craft.diagnosis = this.diagnosis(user, row);
              course.generation = newCourseGeneration(course, 'creation');
            }
          }
          row.status = course ? 'building' : 'queued';
          authorizeCraftTask(row, task.id, task.generation + 1);
          await this.store.controlTask({ id: task.id, action, expectedVersion: task.version, actorId: user.id });
        }
      } else {
        if (course && ['ready', 'active', 'archived'].includes(course.status)) throw new ConflictException('课程已完成，请打开结果');
        if (['queued', 'running', 'retry_wait', 'cancel_requested'].includes(task.state)) {
          await this.store.controlTask({ id: task.id, action, expectedVersion: task.version, actorId: user.id });
        }
        if (course) course.status = 'cancelled';
        row.status = 'cancelled';
      }
      row.revision++;
      row.updatedAt = new Date().toISOString();
      row.commands.push({ key: command.requestKey, hash, kind: action });
      return this.view(row);
    });
  }
}
