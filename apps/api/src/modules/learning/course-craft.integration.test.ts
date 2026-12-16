import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';

const {sourceCoursePipelineFixture}=require('../../../../../scripts/qa/source-course-fixture.cjs');
describe('model course crafting with real SQLite transactions and source-course workers',()=>{
  const directory=mkdtempSync(join(tmpdir(),'study-craft-')),prior={...process.env},base='/learning/course-craft';
  const postgresUrl=process.env.STUDY_TEST_CRAFT_POSTGRES_URL;let pgPool:Pool|undefined,pgSchema:string|undefined;
  let app:any,store:any,chat:any,worker:any,research:any,sourceWorker:any,parent:any,other:any,studentId:string;
  async function call(method:string,path:string,body?:any,actor=parent,status=method==='get'?200:201){let req=(request(app.getHttpServer()) as any)[method]('/api'+path);if(actor)req=req.set('Authorization','Bearer '+actor.token);if(body)req=req.send(body);const result=await req;expect(result.status,JSON.stringify(result.body)).toBe(status);return result.body.data;}
  async function boot(){const {AppModule}=require('../../../dist/apps/api/src/app.module.js');app=await NestFactory.create(AppModule,{logger:false});require('../../../dist/apps/api/src/common/http-body.js').configureJsonBody(app);app.setGlobalPrefix('api');await app.init();
    store=app.get(require('../../../dist/apps/api/src/infrastructure/in-memory-store.service.js').InMemoryStoreService);chat=app.get(require('../../../dist/apps/api/src/modules/ai/xiaojiu-chat.service.js').XiaojiuChatService);
    worker=app.get(require('../../../dist/apps/api/src/modules/learning/course-craft-worker.service.js').CourseCraftWorkerService);research=app.get(require('../../../dist/apps/api/src/modules/learning/course-craft-research.service.js').CourseCraftResearchService);sourceWorker=app.get(require('../../../dist/apps/api/src/modules/learning/source-course-worker.service.js').SourceCourseWorkerService);
    vi.spyOn(chat,'enabled','get').mockReturnValue(true);
    vi.spyOn(research,'search').mockResolvedValue([{title:'匿名课堂观察',url:'https://example.org/education',content:'匿名阅览室观察：两个周末排队，两个工作日有空位。尚未记录晚间，也不知道当天是否有活动。只记录人数和开放时段，不收集个人姓名。',kind:'search_excerpt',retrievedAt:new Date().toISOString()}]);
    vi.spyOn(chat,'structured').mockImplementation(async(input:any,_schema:any,check:any)=>{
      const context=JSON.parse(input.context);if(!context.goal)return{...check({title:'从观察到解释',overview:'区分观察与解释，比较条件，并设计可以验证的后续观察。',questions:[{id:'prior',title:'你已经了解哪些方法？',kind:'multiple',options:[{id:'observation',label:'记录事实'},{id:'contrast',label:'比较条件'}]}]}),modelId:input.modelId,modelName:'synthetic'};
      if(context.topic==='首课存在复核疑点') context.goal+='[review-uncertain]';
      const response = sourceCoursePipelineFixture(context,input.message);
      if (JSON.parse(input.message).node) return { ...check(response), modelId: input.modelId, modelName: 'synthetic' };
      if(JSON.parse(input.message).stage==='outline'&&context.topic.includes('八课'))response.lessons=Array.from({length:8},(_,i)=>({...response.lessons[i%2],title:'观察课 '+(i+1)}));
      if(JSON.parse(input.message).stage==='outline'&&context.topic)response.units=[{title:'观察与比较',objective:'区分事实与解释',lessonIndices:response.lessons.map((_:any,index:number)=>index)}];
      if(JSON.parse(input.message).stage==='outline'&&context.topic==='核对主题课程分组')response.units=[
        {title:'观察',objective:'记录现象',lessonIndices:[0]},
        {title:'比较',objective:'检验解释',lessonIndices:[1]}
      ];
      return{...check(response),modelId:input.modelId,modelName:'synthetic'};
    });
  }
  beforeAll(async()=>{if(postgresUrl){const url=new URL(postgresUrl);if(url.hostname!=='127.0.0.1'||url.port!=='15458'||url.pathname!=='/study_agent_qa')throw Error('Dedicated craft PostgreSQL database required');pgPool=new Pool({connectionString:postgresUrl});pgSchema='craft_qa_'+randomUUID().replaceAll('-','');await pgPool.query('CREATE SCHEMA '+pgSchema);url.searchParams.set('options','-c search_path='+pgSchema);process.env.DATABASE_URL=url.toString();}Object.assign(process.env,{NODE_ENV:'development',STUDY_STORAGE:postgresUrl?'postgres':'sqlite',STUDY_DATA_DIR:directory,STUDY_WORKER_ENABLED:'false',STUDY_SEED_FOUNDATION:'false',XIAOJIU_CHAT_ENABLED:'false'});await boot();parent=await call('post','/auth/register',{principal:'craft-parent@test',credential:'Course-test-only'},null);other=await call('post','/auth/register',{principal:'craft-other@test',credential:'Course-test-only'},null);studentId=(await call('post','/students',{nickname:'合成测试',grade:4,preferredSessionMinutes:15,defaultVersionMap:{math:'',chinese:'',english:''}})).profile.id;});
  afterAll(async()=>{vi.restoreAllMocks();await app.close();if(pgPool){if(pgSchema)await pgPool.query('DROP SCHEMA '+pgSchema+' CASCADE');await pgPool.end();}for(const k of Object.keys(process.env))if(!(k in prior))delete process.env[k];Object.assign(process.env,prior);rmSync(directory,{recursive:true,force:true});});
  const start=(prompt='用观察区分事实与解释',extra={})=>call('post',base,{prompt,modelId:'auto',requestKey:randomUUID(),...extra});
  async function prepared(prompt?:string,extra={}){const run=await start(prompt,extra);expect(await worker.runNext()).toBe(true);return call('get',base+'/'+run.id);}
  function answer(run:any,extra={}){return{expectedRevision:run.revision,requestKey:randomUUID(),scale:'brief',answers:run.questions.map((q:any)=>({questionId:q.id,selected:[],text:'',skipped:true})),...extra};}
  async function parkTopic(prompt='先确认第一节再决定是否继续') {
    const run = await prepared(prompt), path = base+'/'+run.id;
    await call('post',path+'/answers',answer(run));
    await sourceWorker.runNext();
    const plan = await call('get',path);
    await call('post',path+'/outline',{expectedRevision:plan.revision,requestKey:randomUUID(),
      fingerprint:plan.blueprint.fingerprint,delivery:'first'});
    await sourceWorker.runNext();
    return {path,parked:await call('get',path)};
  }
  const actionFor = (run:any) => ({expectedRevision:run.revision,requestKey:randomUUID(),fingerprint:run.preview.fingerprint});
  it('withholds an uncertain lesson, allows writing to finish, and leaves the whole course awaiting review', async()=>{
    const {path,parked}=await parkTopic('首课存在复核疑点');
    expect(parked).toMatchObject({status:'lesson_ready',preview:{reviewed:1,planned:2}});
    expect(parked.preview.lesson).toBeUndefined();
    await call('post',path+'/adopt-lesson',actionFor(parked),parent,409);
    await call('post',path+'/continue',{...actionFor(parked),scope:'next'});
    await sourceWorker.runNext();
    const ready=await call('get','/learning/source-courses/'+parked.courseId);
    expect(ready).toMatchObject({status:'ready',confirmedAt:null,lessonCount:2});
    expect(ready.generation.reviews[0].decision).toBe('uncertain');
    expect(ready.craftPreview.sessions).toHaveLength(0);
  });
  it('requires owner adoption, resumes each frozen session after retry, and keeps practice and fingerprints on full confirmation', async()=>{
    const {path,parked} = await parkTopic('八课课程按需续写');
    const root='/learning/source-courses/'+parked.courseId,sessions='/learning/classroom/sessions';
    expect(parked).toMatchObject({status:'lesson_ready',preview:{reviewed:1,planned:8,lesson:{title:'观察课 1'}}});
    expect(parked.preview.lesson).not.toHaveProperty('questions');
    expect(parked.preview).not.toHaveProperty('sessionId');
    expect(await sourceWorker.runNext()).toBe(false);
    const first = {sourceCourseId:parked.courseId,lessonId:parked.preview.lesson.id};
    await call('post',sessions,first,parent,409);
    const adopt=actionFor(parked);
    await call('post',path+'/adopt-lesson',adopt,other,404);
    await call('post',path+'/adopt-lesson',{...adopt,fingerprint:'a'.repeat(64)},parent,409);
    const adopted=await call('post',path+'/adopt-lesson',adopt);
    expect(adopted.preview.lesson).toBeUndefined();
    expect((await call('post',path+'/adopt-lesson',adopt)).preview.sessionId).toBe(adopted.preview.sessionId);
    const opened=await call('post',sessions,first);
    expect(opened).toMatchObject({id:adopted.preview.sessionId,contentStatus:'current',previewCraftId:parked.id});
    expect(opened.lesson.nextLessonId).toBe('source:'+parked.courseId+':2');
    await call('post',sessions,{...first,lessonId:opened.lesson.nextLessonId},parent,409);
    await call('post',sessions,first,other,403);
    await call('post',sessions+'/'+opened.id+'/answers',{questionId:opened.lesson.questions[0].id,selectedIndex:0,requestKey:randomUUID()});
    const draft=await call('get',root);
    expect(draft).toMatchObject({status:'queued',confirmedAt:null,fingerprint:null,lessons:[],formalMeasurementEligible:false});
    expect(draft.craftPreview.sessions[0]).toMatchObject({sessionId:opened.id,lessonId:first.lessonId});
    const entry=(await call('get','/learning/source-courses')).find((row:any)=>row.id===parked.courseId);
    expect(entry.adoptedVisit).toMatchObject({sessionId:opened.id,lessonId:first.lessonId,title:opened.lesson.title});
    await call('post',root+'/confirm',{expectedRevision:draft.revision,fingerprint:'b'.repeat(64),requestKey:randomUUID()},parent,409);
    const next={...actionFor(adopted),scope:'next'};
    const continuing=await call('post',path+'/continue',next);
    expect(continuing.status).toBe('building');
    expect((await call('post',path+'/continue',next)).revision).toBe(continuing.revision);
    await call('post',path+'/continue',{...next,scope:'all'},parent,409);
    vi.mocked(chat.structured).mockRejectedValueOnce(Error('synthetic writer failure'));
    await sourceWorker.runNext();
    const failed=await call('get',path);
    expect(failed).toMatchObject({status:'failed',preview:{sessionId:opened.id,reviewed:1}});
    await call('post',path+'/retry',{expectedRevision:failed.revision,requestKey:randomUUID()});
    await sourceWorker.runNext();
    const second = await call('get',path);
    expect(second).toMatchObject({status:'lesson_ready',preview:{reviewed:2,lesson:{id:opened.lesson.nextLessonId}}});
    const adoptedAgain=await call('post',path+'/adopt-lesson',actionFor(second));
    expect(adoptedAgain.preview).toMatchObject({lessonIndex:1,lessonId:opened.lesson.nextLessonId});
    expect((await call('post',sessions,first)).previewCraftId).toBeUndefined();
    const both=await call('get',root);
    expect(both.craftPreview.sessions.map((v:any)=>v.sessionId)).toEqual([opened.id,adoptedAgain.preview.sessionId]);
    await call('post',path+'/continue',{...actionFor(adoptedAgain),scope:'all'});
    await sourceWorker.runNext();
    const ready=await call('get',root);
    expect(ready).toMatchObject({status:'ready',lessonCount:8,confirmedAt:null});
    expect((await call('post',sessions,first)).id).toBe(opened.id);
    await call('post',sessions,{...first,lessonId:ready.lessons[2].id},parent,409);
    const manuscript=await call('post',root+'/authoring');
    manuscript.content.lessons[0].questions[0].explanation='更改已采用课堂的解释。';
    await call('patch',root+'/content',{expectedRevision:ready.revision,requestKey:randomUUID(),content:manuscript.content},parent,409);
    await call('patch',root,{expectedRevision:ready.revision,requestKey:randomUUID(),title:ready.title,goal:ready.goal,
      lessons:ready.lessons.map(({id,title,objective}:any,i:number)=>({id,title:i?title:'覆盖原课堂',objective}))},parent,409);
    await call('post',root+'/confirm',{expectedRevision:ready.revision,requestKey:randomUUID(),fingerprint:ready.fingerprint});
    const resumed=await call('post',sessions,first);
    expect((await call('get',root)).adoptedVisit).toBeUndefined();
    expect(resumed).toMatchObject({id:opened.id,contentStatus:'current',contentFingerprint:opened.contentFingerprint});
    expect(resumed.answers).toHaveLength(1);
    expect(resumed.answers[0].answerExposure).toBeUndefined();
    expect(resumed.authoringAnswerExposure).toBe(true);
    const again=await call('post',sessions+'/'+opened.id+'/answers',{questionId:opened.lesson.questions[1].id,selectedIndex:1,requestKey:randomUUID()});
    expect(again.answers[1].answerExposure).toBe('authorship');
    expect(resumed.previewCraftId).toBeUndefined();
    expect((await call('post',sessions,{...first,lessonId:opened.lesson.nextLessonId})).id).toBe(adoptedAgain.preview.sessionId);
  });
  it('restores a parked task after cancellation and blocks stale previews without consuming another generation',async()=>{
    const {path,parked} = await parkTopic();
    const stopped=await call('post',path+'/cancel',{expectedRevision:parked.revision,requestKey:randomUUID()});
    const restored=await call('post',path+'/retry',{expectedRevision:stopped.revision,requestKey:randomUUID()});
    expect(restored.status).toBe('lesson_ready');
    expect(await sourceWorker.runNext()).toBe(false);
    await store.transaction(()=>{
      const course=store.find('sourceCourses',{id:parked.courseId});
      store.find('studioSourceMaterials',{id:course.sources[0].materialId}).updatedAt='2025-10-01T00:00:00.000Z';
    });
    const stale=await call('get',path);
    expect(stale.preview.blocked).toBe(true);
    expect(stale.preview.lesson).toBeUndefined();
    await call('post',path+'/adopt-lesson',actionFor(restored),parent,409);
    await call('post',path+'/continue',{...actionFor(restored),scope:'all'},parent,409);
    expect(await sourceWorker.runNext()).toBe(false);
  });
  function revision(view: any, action: string, index = 0) {
    return { expectedRevision: view.revision, requestKey: randomUUID(), fingerprint: view.blueprint.fingerprint,
      action, lessonIndex: index, nodeFingerprint: view.blueprint.lessons[index].fingerprint };
  }
  it('limits a short course to one reviewed lesson and requires confirmation before writing', async () => {
    const run = await prepared('一节课学习比较条件', { scale: 'single' });
    const path = base + '/' + run.id;
    expect(run.scale).toBe('single');
    await call('post', path + '/answers', answer(run), parent, 400);
    const work = await call('post', path + '/answers', answer(run, { scale: 'single' }));
    await sourceWorker.runNext();
    const plan = await call('get', path);
    expect(plan.status).toBe('awaiting_blueprint');
    expect(plan.blueprint.maxLessons).toBe(1);
    expect(plan.blueprint.lessons).toHaveLength(1);
    expect(plan.blueprint.units).toHaveLength(1);
    await call('post', path + '/outline-revision', revision(plan, 'split'), parent, 400);
    expect(await sourceWorker.runNext()).toBe(false);
    await call('post', path + '/outline', { expectedRevision: plan.revision, requestKey: randomUUID(),
      fingerprint: plan.blueprint.fingerprint });
    await sourceWorker.runNext();
    const course = await call('get', '/learning/source-courses/' + work.courseId);
    expect(course.generation).toMatchObject({ plannedLessons: 1, draftedLessons: 1, reviewedLessons: 1 });
    expect(course.formalMeasurementEligible).toBe(false);
  });
  it('edits, deepens, splits and restores only the selected node with scope and replay checks', async () => {
    const run = await prepared('核对主题课程分组');
    const path = base + '/' + run.id, change = path + '/outline-revision';
    const work = await call('post', path + '/answers', answer(run));
    await sourceWorker.runNext();
    const original = await call('get', path);
    const edit = { ...revision(original, 'edit'), instruction: '从记录一次具体观察开始。' };
    await call('post', change, { ...edit, lessonIndex: 1 }, parent, 409);
    await call('post', change, { ...edit, title: '强行覆盖' }, parent, 400);
    await call('post', change, edit, other, 404);
    await call('post', change, edit);
    await call('post', change, edit);
    await call('post', change, { ...edit, instruction: '变更原来的请求内容' }, parent, 409);
    await sourceWorker.runNext();
    const edited = await call('get', path);
    expect(edited.blueprint.previous).toMatchObject({ action: 'edit', lessonIndex: 0, fingerprint: original.blueprint.fingerprint });
    expect(edited.blueprint.previous.lessons).toEqual(original.blueprint.lessons);
    expect(edited.blueprint.lessons[1]).toEqual(original.blueprint.lessons[1]);
    expect(edited.blueprint.lessons[0].fingerprint).not.toBe(edit.nodeFingerprint);
    expect(edited.blueprint.lessons[0]).not.toHaveProperty('sourceKeys');
    await call('post', change, { ...edit, requestKey: randomUUID() }, parent, 409);
    const deepen = revision(edited, 'deepen');
    await call('post', change, deepen);
    await sourceWorker.runNext();
    const deeper = await call('get', path);
    expect(deeper.blueprint.previous.action).toBe('deepen');
    expect(deeper.blueprint.lessons).toHaveLength(2);
    const split = revision(deeper, 'split');
    await call('post', change, split);
    await sourceWorker.runNext();
    const after = await call('get', path);
    expect(after.blueprint.units.map((u: any) => u.lessonIndices)).toEqual([[0, 1], [2]]);
    expect(after.blueprint.lessons[2].title).toBe(original.blueprint.lessons[1].title);
    expect(after.blueprint.remainingAdjustments).toBe(2);
    const undo = { expectedRevision: after.revision, action: 'undo', requestKey: randomUUID(),
      fingerprint: after.blueprint.fingerprint, previousFingerprint: deeper.blueprint.fingerprint };
    await call('post', change, { ...undo, previousFingerprint: original.blueprint.fingerprint }, parent, 409);
    const beforeCalls = chat.structured.mock.calls.length;
    const restored = await call('post', change, undo);
    expect((await call('post', change, undo)).revision).toBe(restored.revision);
    expect(restored.blueprint.fingerprint).toBe(deeper.blueprint.fingerprint);
    expect(restored.blueprint.previous).toBeUndefined();
    expect(restored.blueprint.remainingAdjustments).toBe(2);
    expect(await sourceWorker.runNext()).toBe(false);
    expect(chat.structured.mock.calls.length).toBe(beforeCalls);
    await call('post', path + '/outline', { expectedRevision: restored.revision, requestKey: randomUUID(),
      fingerprint: restored.blueprint.fingerprint });
    await call('post', change, revision(restored, 'deepen'), parent, 409);
    await sourceWorker.runNext();
    const course = await call('get', '/learning/source-courses/' + work.courseId);
    expect(course.generation.reviewedLessons).toBe(2);
    for (const [input] of chat.structured.mock.calls.slice(beforeCalls)) {
      expect(JSON.parse(input.context).preferences.adjustments).not.toContain(edit.instruction);
    }
  });
  it('rejects a node response with new sources and retries from the frozen outline', async () => {
    const run = await prepared('加深一节短课中的推理');
    const path = base + '/' + run.id;
    await call('post', path + '/answers', answer(run, { scale: 'single' }));
    await sourceWorker.runNext();
    const plan = await call('get', path);
    await call('post', path + '/outline-revision', revision(plan, 'deepen'));
    chat.structured.mockImplementationOnce(async (input: any, _schema: any, check: any) => {
      const { node } = JSON.parse(input.message);
      return { ...check({ lessons: [{ ...node.target, title: '擅自替换来源', sourceKeys: ['unknown'] }] }),
        modelId: input.modelId, modelName: 'synthetic' };
    });
    await sourceWorker.runNext();
    const failed = await call('get', path);
    expect(failed.status).toBe('failed');
    expect(failed.blueprint).toBeUndefined();
    await call('post', path + '/retry', { expectedRevision: failed.revision, requestKey: randomUUID() });
    await sourceWorker.runNext();
    const recovered = await call('get', path);
    expect(recovered.blueprint.previous.fingerprint).toBe(plan.blueprint.fingerprint);
    expect(recovered.blueprint.remainingAdjustments).toBe(4);
    expect(recovered.blueprint.lessons).toHaveLength(1);
  });
  it('keeps first-lesson commands on the learner’s own course and refuses revoked learning access', async()=>{
    const profile=await call('post','/students',{nickname:'按课授权',grade:4,preferredSessionMinutes:15,defaultVersionMap:{math:'',chinese:'',english:''}});
    const childId=profile.profile.id,grant='/students/'+childId+'/learning-access';
    const access=await call('post',grant,{enabled:true,expectedVersion:0,requestKey:randomUUID(),reason:'验证本人先行课堂'});
    const code=await call('post',grant+'/codes',{expectedVersion:access.version,requestKey:randomUUID()});
    const learner=await call('post','/auth/learning-code',{code:code.code},null);
    const start=await call('post',base,{prompt:'观察与解释的比较',studentId:childId,subject:'math',modelId:'auto',requestKey:randomUUID()},learner);
    const path=base+'/'+start.id,get=()=>call('get',path,undefined,learner);
    await worker.runNext();
    await call('post',path+'/answers',answer(await get()),learner);
    await sourceWorker.runNext();
    const plan=await get();
    await call('post',path+'/outline',{expectedRevision:plan.revision,requestKey:randomUUID(),fingerprint:plan.blueprint.fingerprint,delivery:'first'},learner);
    await sourceWorker.runNext();
    const parked=await get(),accept=actionFor(parked);
    await call('post',path+'/adopt-lesson',accept,parent,404);
    const accepted=await call('post',path+'/adopt-lesson',accept,learner);
    expect(accepted.preview.sessionId).toBeTruthy();
    await call('get','/learning/classroom/sessions/'+accepted.preview.sessionId,undefined,parent,403);
    const resume={...actionFor(accepted),scope:'next'};
    await call('post',path+'/continue',resume,parent,404);
    await call('post',path+'/continue',resume,learner);
    await sourceWorker.runNext();
    expect((await get()).status).toBe('completed');
    await call('post',grant,{enabled:false,expectedVersion:access.version,requestKey:randomUUID(),reason:'结束个人学习授权'});
    await call('post',path+'/adopt-lesson',accept,learner,401);
    await call('post',path+'/continue',resume,learner,401);
  });
  it('projects a confirmed topic blueprint to list, course and classroom without claiming an upload',async()=>{
    const run=await prepared('核对主题课程分组');
    const saved=await call('post',base+'/'+run.id+'/answers',answer(run));
    await sourceWorker.runNext();
    const blueprint=await call('get',base+'/'+run.id);
    await call('post',base+'/'+run.id+'/outline',{
      expectedRevision:blueprint.revision,requestKey:randomUUID(),fingerprint:blueprint.blueprint.fingerprint
    });
    await sourceWorker.runNext();
    const root='/learning/source-courses',course=await call('get',root+'/'+saved.courseId);
    expect(course).toMatchObject({origin:'ai-topic',topicSource:'search',units:blueprint.blueprint.units});
    expect(course.units).toHaveLength(2);
    expect(course).not.toHaveProperty('materialKinds');
    await call('post',root+'/'+course.id+'/confirm',{
      expectedRevision:course.revision,fingerprint:course.fingerprint,requestKey:randomUUID()
    });
    const lesson=course.lessons[1];
    const opened=await call('post','/learning/classroom/sessions',{lessonId:lesson.id,sourceCourseId:course.id});
    expect(opened.materialNotice).toContain('主题与检索摘要');
    const summary=(await call('get',root)).find((item:any)=>item.id===course.id);
    expect(summary).toMatchObject({origin:'ai-topic',topicSource:'search',units:course.units,
      lastSessionId:opened.id,nextSessionId:opened.id,lastLessonTitle:lesson.title,nextLessonId:lesson.id});
    expect(summary).not.toHaveProperty('sources');
    expect(summary).not.toHaveProperty('lessons');
    expect(summary).not.toHaveProperty('lastPractice');
    const answered=await call('post','/learning/classroom/sessions/'+opened.id+'/answers',{
      questionId:opened.lesson.questions[0].id,selectedIndex:0,requestKey:randomUUID()
    });
    await call('post','/learning/classroom/sessions',{lessonId:course.lessons[0].id,sourceCourseId:course.id});
    const history=await call('get',root+'/'+course.id);
    expect(history.lastLessonId).toBe(course.lessons[0].id);
    expect(history.lastPractice).toEqual({sessionId:opened.id,lessonId:lesson.id,lessonTitle:lesson.title,
      total:lesson.questions.length,answered:1,at:answered.answers[0].at});
    expect((await call('get',root,undefined,other)).some((item:any)=>item.id===course.id)).toBe(false);
  });
  it('sends the exact selected model and topic, persists the original request across restart and hides other owners',async()=>{const command={prompt:'小学数学六年级上学期',modelId:'auto',requestKey:randomUUID(),studentId,subject:'math'},run=await call('post',base,command);expect(run.modelId).not.toBe('auto');expect(run.status).toBe('queued');expect(run).not.toHaveProperty('authorization');expect((await call('post',base,command)).id).toBe(run.id);await call('post',base,{...command,prompt:'另一个主题'},parent,409);await call('get',base+'/'+run.id,undefined,other,404);expect((await call('get',base,undefined,other))).toHaveLength(0);vi.restoreAllMocks();await app.close();await boot();await worker.runNext();const saved=await call('get',base+'/'+run.id);expect(saved.status).toBe('awaiting_answers');expect(research.search).toHaveBeenCalledWith(command.prompt,run.modelId,expect.any(AbortSignal),expect.any(Function));expect(saved.questions).toHaveLength(1);expect(saved.sources[0].kind).toBe('search_excerpt');await store.requestContext(()=>expect(store.find('students',{id:studentId}).grade).toBe(4));});
  it('rejects invalid or incomplete answers and creates one course from a repeated skip command',async()=>{const run=await prepared();await call('post',base+'/'+run.id+'/answers',answer(run,{answers:[]}),parent,400);await call('post',base+'/'+run.id+'/answers',answer(run,{answers:[{questionId:'prior',selected:['forged'],text:'',skipped:false}]}),parent,400);const command=answer(run),saved=await call('post',base+'/'+run.id+'/answers',command);expect(saved.status).toBe('building');expect((await call('post',base+'/'+run.id+'/answers',command)).courseId).toBe(saved.courseId);expect(await sourceWorker.runNext()).toBe(true);const blueprint=await call('get',base+'/'+run.id);expect(blueprint.status).toBe('awaiting_blueprint');expect(blueprint.blueprint.lessons).toHaveLength(2);expect(blueprint.blueprint.fingerprint).toMatch(/^[a-f0-9]{64}$/);const confirm={expectedRevision:blueprint.revision,requestKey:randomUUID(),fingerprint:blueprint.blueprint.fingerprint};await call('post',base+'/'+run.id+'/outline',{...confirm,fingerprint:'f'.repeat(64)},parent,409);await call('post',base+'/'+run.id+'/outline',confirm);await call('post',base+'/'+run.id+'/outline',confirm);await sourceWorker.runNext();const final=await call('get',base+'/'+run.id);expect(final.status).toBe('completed');const course=await call('get','/learning/source-courses/'+final.courseId);expect(course.lessons.length).toBe(2);expect(course.generation.modelId).toBe(run.modelId);expect(course.formalMeasurementEligible).toBe(false);await call('post','/learning/source-courses/'+course.id+'/confirm',{expectedRevision:course.revision,fingerprint:course.fingerprint,requestKey:randomUUID()});});
  it('supports more than six lessons in a topic course and preserves the original source-course limit',async()=>{const run=await prepared('观察与比较的八课课程'),saved=await call('post',base+'/'+run.id+'/answers',answer(run));await sourceWorker.runNext();const blueprint=await call('get',base+'/'+run.id);expect(blueprint.blueprint.lessons).toHaveLength(8);await call('post',base+'/'+run.id+'/outline',{expectedRevision:blueprint.revision,requestKey:randomUUID(),fingerprint:blueprint.blueprint.fingerprint});await sourceWorker.runNext();const course=await call('get','/learning/source-courses/'+saved.courseId);expect(course.lessons).toHaveLength(8);expect(course.generation.plannedLessons).toBe(8);const author=await call('post','/learning/source-courses/'+course.id+'/authoring');expect(author.maximumLessons).toBe(20);const edited=await call('patch','/learning/source-courses/'+course.id+'/content',{expectedRevision:author.revision,requestKey:randomUUID(),content:author.content},parent,200);expect(edited.lessonCount).toBe(8);});
  it('lets the model revise a saved blueprint, preserves the prior outline and requires new confirmation',async()=>{const run=await prepared(),building=await call('post',base+'/'+run.id+'/answers',answer(run));await sourceWorker.runNext();const first=await call('get',base+'/'+run.id);expect(first.status).toBe('awaiting_blueprint');const command={expectedRevision:first.revision,fingerprint:first.blueprint.fingerprint,instruction:'从生活中的例子开始，先讲清观察再讲解释',requestKey:randomUUID()};await call('post',base+'/'+run.id+'/outline-revision',command);await call('post',base+'/'+run.id+'/outline-revision',command);await sourceWorker.runNext();const next=await call('get',base+'/'+run.id);expect(next.status).toBe('awaiting_blueprint');expect(next.blueprint.units).toHaveLength(1);await store.requestContext(()=>{const row=store.find('sourceCourses',{id:building.courseId});expect(row.craft.adjustments).toEqual([command.instruction]);expect(row.edits.filter((entry:any)=>entry.changes.kind==='craft-outline')).toHaveLength(1);expect(row.generation.lessons).toHaveLength(0);});});
  it('cancels queued preparation and restarts the same task explicitly',async()=>{const run=await start(),cancelled=await call('post',base+'/'+run.id+'/cancel',{expectedRevision:run.revision,requestKey:randomUUID()});expect(cancelled.status).toBe('cancelled');expect(await worker.runNext()).toBe(false);const retry=await call('post',base+'/'+run.id+'/retry',{expectedRevision:cancelled.revision,requestKey:randomUUID()});expect(retry.id).toBe(run.id);await worker.runNext();expect((await call('get',base+'/'+run.id)).status).toBe('awaiting_answers');});
  it('retains search checkpoints when question generation fails and retries without searching again',async()=>{const run=await start();(chat.structured as any).mockRejectedValueOnce(Error('synthetic provider failure'));await worker.runNext();const row=await call('get',base+'/'+run.id);expect(row.status).toBe('failed');expect(row.sources).toHaveLength(1);const before=(research.search as any).mock.calls.length;await call('post',base+'/'+run.id+'/retry',{expectedRevision:row.revision,requestKey:randomUUID()});await worker.runNext();expect((research.search as any).mock.calls.length).toBe(before);expect((await call('get',base+'/'+run.id)).status).toBe('awaiting_answers');});
  it('distinguishes authorization from throttling without returning provider text in either stage',async()=>{
    const {GatewayError}=require('../../../dist/apps/api/src/modules/ai/gateway-error.js');
    vi.mocked(chat.structured).mockRejectedValueOnce(new GatewayError('client','private provider text'));
    const failed=await prepared('用生活实例理解平均数');
    expect(failed).toMatchObject({status:'failed',errorCode:'gateway_client'});
    expect(JSON.stringify(failed)).not.toContain('private provider text');
    const run=await prepared('用生活实例理解平均数');
    await call('post',base+'/'+run.id+'/answers',answer(run));
    vi.mocked(chat.structured).mockRejectedValueOnce(new GatewayError('rate','private provider text'));
    await sourceWorker.runNext();
    const response=await call('get',base+'/'+run.id);
    expect(response).toMatchObject({status:'failed',errorCode:'gateway_rate'});
    expect(JSON.stringify(response)).not.toContain('private provider text');
  });
  it('withholds a split contact request before a learner can see the blueprint', async () => {
    const run = await prepared('观察与比较的条件', { studentId, subject: 'math' });
    const building = await call('post', base + '/' + run.id + '/answers', answer(run));
    vi.mocked(chat.structured).mockImplementationOnce(async (input: any, _schema: any, check: any) => {
      const response = sourceCoursePipelineFixture(JSON.parse(input.context), input.message);
      response.units = [{ title: '观察与比较', objective: '区分事实与解释', lessonIndices: [0, 1] }];
      response.overview = '先比较相同的条件，再加我微\u200b信聊观察结果。';
      return { ...check(response), modelId: input.modelId, modelName: 'synthetic' };
    });
    await sourceWorker.runNext();
    const view = await call('get', base + '/' + run.id);
    expect(view.status).toBe('failed');
    expect(view.blueprint).toBeUndefined();
    await store.requestContext(() => {
      expect(store.find('sourceCourses', { id: building.courseId }).generation.outline).toBeFalsy();
    });
  });
  it('plans a learner course from their measured results, and leaves them out when nothing was measured',async()=>{
    const diagnostics=app.get(require('../../../dist/apps/api/src/modules/diagnostics/diagnostics.service.js').DiagnosticsService);
    const estimate=(atomName:string,status:string,grade=4)=>({atomId:'core:math:'+atomName,atomName,grade,status,mastery:0.5,
      scoredCount: 3, lastMeasuredAt: '2026-11-11T00:00:00.000Z', evidenceIds:['private-evidence']});
    const scope = { id: randomUUID(), studentId, subject: 'math', version: 1, grade: 5, term: 'upper', textbookVolumeId: null, textbookVersion: '研究样本',
      currentAtomId: null, learnedAtomIds: ['core:math:分数加法','core:math:乘法','core:math:比例'], minutesPerSession: 15, confirmedAt: new Date().toISOString(),
      progressMode: 'knowledge', selectedLessonIds: [] };
    await store.transaction(() => { store.append('learningScopes', scope); });
    const contexts:any[]=[];const original=(chat.structured as any).getMockImplementation();
    const stage=(message:string)=>{try{return JSON.parse(message).stage;}catch{return null;}};
    (chat.structured as any).mockImplementation(async(input:any,schema:any,check:any)=>{if(stage(input.message)==='outline')contexts.push({system:input.system,context:JSON.parse(input.context)});return original(input,schema,check);});
    const measuredProfile = { studentId, subject: 'math', scope,
      estimates: [estimate('分数加法','fragile',5),estimate('乘法','secure',3),estimate('比例','unknown'),estimate('超出范围','fragile')] };
    const profile=vi.spyOn(diagnostics,'profile').mockReturnValueOnce(measuredProfile);
    try{
    const measured=await prepared('分数加法复习',{studentId,subject:'math'});await call('post',base+'/'+measured.id+'/answers',answer(measured));await sourceWorker.runNext();
    expect(profile).toHaveBeenCalledWith(expect.objectContaining({id:parent.user.id}),studentId,'math');
    const results=contexts[0].context.learnerResults;expect(results).toMatchObject({subject:'math',secure:['乘法'],fragile:['分数加法'],learning:[]});
    expect(JSON.stringify(results)).not.toMatch(/超出范围|比例|private-evidence|0\.5|scopeFingerprint|measuredAt/);expect(contexts[0].system).toContain('learnerResults');
    const measuredRun=await call('get',base+'/'+measured.id),blueprint=measuredRun.blueprint;expect(blueprint.learnerResults).toMatchObject({secure:['乘法'],fragile:['分数加法']});
    // 232 §4.2 摸底 tab: the course page shows the same starting point to its owner.
    expect((await call('get','/learning/source-courses/'+measuredRun.courseId)).plannedFrom).toMatchObject({secure:['乘法'],fragile:['分数加法'],learning:[]});
    expect(blueprint.learnerResults).toMatchObject({ measuredAt: '2026-11-11T00:00:00.000Z', insufficientCount: 1 });
    expect(blueprint.learnerResults).not.toHaveProperty('scopeFingerprint');
    await store.requestContext(() => {
      const { generationFingerprint } = require('../../../dist/apps/api/src/modules/learning/source-course-pipeline.js');
      const { sourceCourseModelContext } = require('../../../dist/apps/api/src/modules/learning/source-course-content.js');
      const legacy = structuredClone(store.find('sourceCourses', { id: measuredRun.courseId }));
      delete legacy.craft.diagnosis.scopeFingerprint;
      const hash = generationFingerprint(legacy, legacy.generation.input);
      expect(JSON.parse(sourceCourseModelContext(legacy, true))).not.toHaveProperty('learnerResults');
      expect(generationFingerprint(legacy, legacy.generation.input)).toBe(hash);
    });
    profile.mockReturnValueOnce({studentId, subject: 'math', scope, estimates:[estimate('比例','unknown')]});
    const empty=await prepared('另一个主题',{studentId,subject:'math'});await call('post',base+'/'+empty.id+'/answers',answer(empty));await sourceWorker.runNext();
    expect(contexts[1].context).not.toHaveProperty('learnerResults');expect(contexts[1].system).not.toContain('learnerResults');
    const emptyRun=await call('get',base+'/'+empty.id);expect(emptyRun.blueprint).not.toHaveProperty('learnerResults');
    expect(await call('get','/learning/source-courses/'+emptyRun.courseId)).not.toHaveProperty('plannedFrom');
    expect(await call('get',base+'?studentId='+studentId+'&subject=english')).toHaveLength(0);
    expect((await call('get',base+'?audience=self')).every((row:any) => !row.studentId)).toBe(true);
    const access = (status: string) => store.transaction(() => {
      store.find('bindings', { parentUserId: parent.user.id, studentId }).status = status;
    });
    await access('inactive');
    try {
      expect((await call('get',base)).every((row:any) => row.studentId !== studentId)).toBe(true);
      await call('get',base+'?studentId='+studentId+'&subject=math',undefined,parent,403);
      await call('get',base+'/'+measured.id,undefined,parent,403);
      await call('get','/learning/source-courses/'+measuredRun.courseId,undefined,parent,403);
    } finally { await access('active'); }
    const revised = { ...scope, id: randomUUID(), version: 2, learnedAtomIds: ['core:math:乘法'] };
    await store.transaction(() => { store.append('learningScopes', revised); });
    const stale = await call('get',base+'/'+measured.id);
    expect(stale.blueprint).toMatchObject({ needsReplan: true, lessons: [] });
    expect(stale.blueprint).not.toHaveProperty('learnerResults');
    await call('post',base+'/'+measured.id+'/outline-revision',revision(measuredRun,'deepen'),parent,409);
    const hidden = await call('get','/learning/source-courses/'+measuredRun.courseId);
    expect(hidden).not.toHaveProperty('plannedFrom');
    expect(hidden.generation.scopeNote).toBeNull();
    const command = {expectedRevision:stale.revision, fingerprint:blueprint.fingerprint, requestKey:randomUUID()};
    await call('post',base+'/'+measured.id+'/outline',command,parent,409);
    profile.mockReturnValueOnce({ ...measuredProfile, scope: revised });
    await call('post',base+'/'+measured.id+'/outline-revision',{ ...command, instruction:'重新确认学习范围', requestKey:randomUUID() });
    await sourceWorker.runNext();
    expect(contexts[2].context.learnerResults).toMatchObject({ secure:['乘法'], fragile:[] });
    const refreshed = await call('get',base+'/'+measured.id);
    const callCount = (chat.structured as any).mock.calls.length;
    await call('post',base+'/'+measured.id+'/outline',{ expectedRevision:refreshed.revision, fingerprint:refreshed.blueprint.fingerprint, requestKey:randomUUID() });
    await sourceWorker.runNext();
    const writing = (chat.structured as any).mock.calls.slice(callCount);
    expect(writing.length).toBeGreaterThan(0);
    for (const [input] of writing) expect(JSON.parse(input.context)).not.toHaveProperty('learnerResults');
    const adult=await prepared('没有档案的自由主题');const before=profile.mock.calls.length;await call('post',base+'/'+adult.id+'/answers',answer(adult));expect(profile.mock.calls.length).toBe(before);
    expect(await sourceWorker.runNext()).toBe(true);
    expect((await call('get', base + '/' + adult.id)).status).toBe('awaiting_blueprint');
    }finally{profile.mockRestore();(chat.structured as any).mockImplementation(original);}
  });
  it('blocks a worker after its original login is revoked, allowing only explicit authenticated recovery',async()=>{const user=await call('post','/auth/register',{principal:'craft-revoked@test',credential:'Course-test-only'},null),run=await call('post',base,{prompt:'区分观察和推断',modelId:'auto',requestKey:randomUUID()},user);await call('post','/auth/logout',{},user);await worker.runNext();const login=await call('post','/auth/login',{principal:'craft-revoked@test',credential:'Course-test-only'},null);const saved=await call('get',base+'/'+run.id,undefined,login);expect(saved.status).toBe('failed');await call('post',base+'/'+run.id+'/retry',{expectedRevision:saved.revision,requestKey:randomUUID()},login);await worker.runNext();expect((await call('get',base+'/'+run.id,undefined,login)).status).toBe('awaiting_answers');});
  it('includes private runs in account/student deletion and exports no session authorization',async()=>{const {accountRecords,studentRecords,portableRecords}=require('../../../dist/apps/api/src/modules/privacy/privacy-records.js');await store.requestContext(()=>{const own=accountRecords(store,parent.user.id,parent.user.principal);expect(own.courseCraftRuns.length).toBeGreaterThan(0);const portable=portableRecords(own,parent.user.id);expect(JSON.stringify(portable.courseCraftRuns)).not.toContain('sessionTokenHash');expect(JSON.stringify(portable.sourceCourses)).not.toContain('sessionTokenHash');expect(studentRecords(store,studentId).courseCraftRuns.length).toBeGreaterThan(0);});});
  it('confirms only the paired adult, never reads learner results, and preserves a topic-only course through the classroom', async () => {
    const modelId = 'teaching-portal-project', origin = 'http://127.0.0.1:17883';
    vi.stubEnv('CORS_ORIGINS', origin);
    const auth = require('../../../dist/apps/api/src/modules/ai/xiaojiu-project.js');
    const http = require('../../../dist/apps/api/src/modules/ai/portal-http.js');
    const project = require('../../../dist/apps/api/src/modules/ai/teaching-portal-course.js');
    const pending = new Set<string>();
    const uncertain = vi.spyOn(project, 'teachingCourseUncertain').mockImplementation((_version: unknown, scope: unknown) =>
      pending.has(String(scope)));
    const diagnostics = app.get(require('../../../dist/apps/api/src/modules/diagnostics/diagnostics.service.js').DiagnosticsService);
    const profile = vi.spyOn(diagnostics, 'profile');
    let grant = randomUUID();
    const pairing = vi.spyOn(auth, 'teachingAuthorization').mockImplementation((id: unknown) => id === parent.user.id ? grant : null);
    const key = vi.spyOn(http, 'portalCredential').mockReturnValue('x'.repeat(43));
    const enabled = vi.spyOn(chat, 'enabled', 'get').mockReturnValue(false);
    const synth = chat.structured.getMockImplementation();
    const before = chat.structured.mock.calls.length, searched = research.search.mock.calls.length;
    const steps = vi.spyOn(project, 'generateCourseStep').mockImplementation(async (step: any, check: any, authorized: any) => {
      if (!authorized()) throw Error('unexpected grant change');
      expect(step.desktopModelId).toBe('gpt-6.3-astra');
      await step.beforeSend();
      const { modelId: _modelId, modelName: _modelName, ...result } = await synth(step.input, step.schema, check);
      return result;
    });
    const post = async (path: string, body: object, status = 201, actor = parent) => {
      const res = await request(app.getHttpServer()).post('/api' + path).set('Authorization', 'Bearer ' + actor.token)
        .set('x-study-actor', actor.user.id).set('x-study-teaching', 'confirm-project').set('Origin', origin).send(body);
      expect(res.status, JSON.stringify(res.body)).toBe(status);
      return res.body.data;
    };
    const command = { prompt: '区分观察和解释', modelId, desktopModelId: 'gpt-6.3-astra',
      requestKey: randomUUID(), sourceMode: 'topic', studentId, subject: 'math' };
    try {
      await call('post', base, command, parent, 403);
      await post(base, { ...command, modelId: 'auto' }, 400);
      await post(base, { ...command, studentId: randomUUID() }, 403);
      await post(base, { prompt: command.prompt, modelId, requestKey: randomUUID() }, 403, other);
      await post('/learning/source-courses/preflight', { title: '个人资料', goal: '禁止上传项目', language: 'zh-CN', minutesPerSession: 15,
        modelId, selections: [{ materialId: 'local', version: 'f'.repeat(64), pages: [1] }] }, 403);
      const run = await post(base, command), path = base + '/' + run.id;
      expect(run.modelName).toContain(command.desktopModelId);
      expect(run.desktopModelId).toBe(command.desktopModelId);
      expect(run).not.toHaveProperty('projectReceipt');
      await post(base, { ...command, desktopModelId: 'another' }, 409);
      expect(run).toMatchObject({ modelId, sourceMode: 'topic', studentId });
      expect(run).not.toHaveProperty('projectVersion');
      expect(run).not.toHaveProperty('projectTask');
      expect((await post(base, command)).id).toBe(run.id);
      await post(base, { ...command, sourceMode: 'search' }, 409);
      await call('post', base, command, parent, 403);
      expect(await worker.runNext()).toBe(true);
      const asked = await call('get', path);
      expect(asked).toMatchObject({ status: 'awaiting_answers', sources: [{ kind: 'user_topic', url: null, retrievedAt: null }] });
      const cancelled = await call('post', path + '/cancel', { expectedRevision: asked.revision, requestKey: randomUUID() });
      expect(cancelled.status).toBe('cancelled');
      const resume = { expectedRevision: cancelled.revision, requestKey: randomUUID() };
      await call('post', path + '/retry', resume, parent, 403);
      const resumed = await post(path + '/retry', resume);
      expect(resumed).toMatchObject({ status: 'awaiting_answers', questions: asked.questions, sources: asked.sources });
      expect((await post(path + '/retry', resume)).revision).toBe(resumed.revision);
      expect(await worker.runNext()).toBe(false);
      expect(steps).toHaveBeenCalledTimes(1);
      const reply = answer(resumed);
      await call('post', path + '/answers', reply, parent, 403);
      const building = await post(path + '/answers', reply);
      expect((await post(path + '/answers', reply)).courseId).toBe(building.courseId);
      await sourceWorker.runNext();
      const blueprint = await call('get', path);
      expect(blueprint.status).toBe('awaiting_blueprint');
      expect(blueprint.blueprint.scopeNote).toContain('未联网检索');
      expect(blueprint.blueprint).not.toHaveProperty('learnerResults');
      const revise = { expectedRevision: blueprint.revision, fingerprint: blueprint.blueprint.fingerprint,
        requestKey: randomUUID(), instruction: '增加生活中的例子' };
      await call('post', path + '/outline-revision', revise, parent, 403);
      await post(path + '/outline-revision', revise);
      await sourceWorker.runNext();
      const next = await call('get', path);
      const confirm = { expectedRevision: next.revision, fingerprint: next.blueprint.fingerprint, delivery:'first', requestKey: randomUUID() };
      await call('post', path + '/outline', confirm, parent, 403);
      await post(path + '/outline', confirm);
      steps.mockRejectedValueOnce(new auth.ConnectionError('assistant_portal_failed', 'private transport data'));
      await sourceWorker.runNext();
      const failed = await call('get', path);
      expect(failed).toMatchObject({ status: 'failed', errorCode: 'assistant_portal_failed' });
      expect(JSON.stringify(failed)).not.toContain('private transport data');
      expect(await sourceWorker.runNext()).toBe(false);
      const coursePath = '/learning/source-courses/' + failed.courseId;
      const partial = await call('get', coursePath);
      await post(coursePath + '/retry', { expectedRevision: partial.revision, requestKey: randomUUID(), expectedTaskVersion: partial.task.version }, 403);
      const admin = await call('post', '/auth/register', { principal: 'craft-admin@test', credential: 'Course-test-only' }, null);
      await store.transaction(() => { store.find('users', { id: admin.user.id }).role = 'admin'; });
      const adminRetry = (task: { id: string; version: number }) =>
        call('post', '/admin/processing/tasks/' + task.id + '/retry', { expectedVersion: task.version }, admin, 409);
      await adminRetry(partial.task);
      const attempts = steps.mock.calls.length;
      await store.transaction(() => store.controlTask({ id: partial.task.id, action: 'retry',
        expectedVersion: partial.task.version, actorId: admin.user.id }));
      expect(await sourceWorker.runNext()).toBe(true);
      expect(steps.mock.calls).toHaveLength(attempts);
      expect((await call('get', path)).status).toBe('failed');
      const retry = { expectedRevision: failed.revision, requestKey: randomUUID() };
      await call('post', path + '/retry', retry, parent, 403);
      await post(path + '/retry', retry);
      await sourceWorker.runNext();
      const reviewed = await call('get',path);
      expect(reviewed.status).toBe('lesson_ready');
      const untilReview=steps.mock.calls.length;
      const accept=actionFor(reviewed);
      await call('post',path+'/adopt-lesson',accept,parent,403);
      const accepted=await post(path+'/adopt-lesson',accept);
      const more={...actionFor(accepted),scope:'next'};
      await call('post',path+'/continue',more,parent,403);
      expect(steps.mock.calls).toHaveLength(untilReview);
      await post(path+'/continue',more);
      await sourceWorker.runNext();
      expect((await call('get', path)).status).toBe('completed');
      expect(steps.mock.calls.map(([s]: any[]) => s.operation)).toEqual([
        'questions', 'outline-0', 'outline-1', 'lesson-1-0', 'lesson-1-0', 'review-1-0', 'lesson-1-1', 'review-1-1'
      ]);
      for (const [step] of steps.mock.calls as any[]) {
        expect(step.scope).toBe(run.id);
        expect(step.input.modelId).toBe(modelId);
        if (step.input.purpose === 'lesson') {
          expect(step.input.system).toContain('misconception.board 为2至3条');
          expect(step.input.system).not.toContain('板书2至4条短要点');
          expect(step.input.system).toContain('每题的4个选项互不重复');
        }
        if (step.input.purpose === 'review') expect(step.input.system).toContain('未改字段填 null');
        const wire = JSON.stringify(step.input);
        for (const value of [studentId, parent.user.id, parent.token, grant, step.version, 'learnerResults', '合成测试', '检索摘要']) {
          expect(wire).not.toContain(value);
        }
      }
      expect(profile).not.toHaveBeenCalled();
      expect(research.search.mock.calls.length).toBe(searched);
      const course = await call('get', coursePath);
      expect(course.sources[0].title).toBe('用户学习主题');
      expect(course.lessons).toHaveLength(2);
      await call('post', coursePath + '/confirm', { expectedRevision: course.revision, fingerprint: course.fingerprint, requestKey: randomUUID() });
      const session = await call('post', '/learning/classroom/sessions', { sourceCourseId: course.id, lessonId: course.lessons[0].id });
      expect(session.id).toBe(accepted.preview.sessionId);
      expect(session.lesson.questions).toHaveLength(2);
      const search = await post(base, { modelId, prompt: command.prompt, requestKey: randomUUID() });
      expect(search.sourceMode).toBe('search');
      const realSearch = Object.getPrototypeOf(research).search.bind(research);
      research.search.mockImplementationOnce(realSearch);
      const html = '<div class="vrwrap"><h3><a href="https://example.org/info">观察与解释</a></h3>' +
        '<p>课堂学习分为观察、比较、解释与分析，需要结合条件来区分哪些内容是事实。</p></div>';
      const web = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(html));
      steps.mockImplementationOnce(async (step: any, check: any) => {
        await step.beforeSend();
        return check({ queries: ['观察与解释'] });
      });
      try {
        expect(await worker.runNext()).toBe(true);
        expect(web).toHaveBeenCalledTimes(1);
        expect(new URL(String(web.mock.calls[0][0])).searchParams.get('query')).toBe('观察与解释');
      } finally { web.mockRestore(); }
      expect(steps.mock.calls.slice(-2).map(([step]: any[]) => step.operation)).toEqual(['research', 'questions']);
      expect(research.search.mock.calls.length).toBe(searched + 1);
      expect((await call('get', base + '/' + search.id)).sources[0].kind).toBe('search_excerpt');
      const interrupted = await post(base, { ...command, requestKey: randomUUID() });
      const interruptedPath = base + '/' + interrupted.id;
      steps.mockImplementationOnce(async () => {
        pending.add(interrupted.id);
        const active = await call('get', interruptedPath);
        await call('post', interruptedPath + '/cancel', { expectedRevision: active.revision, requestKey: randomUUID() });
        throw new auth.ConnectionError('assistant_portal_uncertain', 'private transport data');
      });
      expect(await worker.runNext()).toBe(true);
      const stopped = await call('get', interruptedPath);
      expect(stopped).toMatchObject({ status: 'cancelled', errorCode: 'assistant_portal_uncertain' });
      expect(stopped.error).toContain('另起一个学习主题');
      const retryStopped = { expectedRevision: stopped.revision, requestKey: randomUUID() };
      await call('post', interruptedPath + '/retry', retryStopped, parent, 403);
      await post(interruptedPath + '/retry', retryStopped, 409);
      expect(await worker.runNext()).toBe(false);
      const unclear = await post(base, { ...command, requestKey: randomUUID() });
      steps.mockRejectedValueOnce(new auth.ConnectionError('assistant_portal_uncertain', 'private transport data'));
      expect(await worker.runNext()).toBe(true);
      const lost = await call('get', base + '/' + unclear.id);
      expect(lost).toMatchObject({ status: 'failed', errorCode: 'assistant_portal_uncertain' });
      expect(lost.error).toContain('核对项目会话');
      await post(base + '/' + unclear.id + '/retry', { expectedRevision: lost.revision, requestKey: randomUUID() }, 409);
      expect(await worker.runNext()).toBe(false);
      // The portal can finish preflight after the login or learner binding has changed.
      const anotherSession = await call('post', '/auth/login', { principal: 'craft-parent@test', credential: 'Course-test-only' }, null);
      const expired = await post(base, { ...command, requestKey: randomUUID() }, 201, anotherSession);
      const send = vi.fn();
      steps.mockImplementationOnce(async (step: any) => {
        await call('post', '/auth/logout', {}, anotherSession);
        await step.beforeSend();
        return send();
      });
      expect(await worker.runNext()).toBe(true);
      expect((await call('get', base + '/' + expired.id)).status).toBe('failed');
      expect(send).not.toHaveBeenCalled();
      const planning = await post(base, { ...command, requestKey: randomUUID() });
      const planningPath = base + '/' + planning.id;
      expect(await worker.runNext()).toBe(true);
      await post(planningPath + '/answers', answer(await call('get', planningPath)));
      const setBinding = (status: string) => store.transaction(() => {
        store.find('bindings', { parentUserId: parent.user.id, studentId }).status = status;
      });
      steps.mockImplementationOnce(async (step: any) => {
        await setBinding('inactive');
        await step.beforeSend();
        return send();
      });
      try { expect(await sourceWorker.runNext()).toBe(true); }
      finally { await setBinding('active'); }
      expect((await call('get', planningPath)).status).toBe('failed');
      expect(send).not.toHaveBeenCalled();
      const revoked = await post(base, { ...command, requestKey: randomUUID() });
      const count = steps.mock.calls.length;
      grant = randomUUID();
      await post(interruptedPath + '/retry', retryStopped, 403);
      expect(await worker.runNext()).toBe(true);
      expect((await call('get', base + '/' + revoked.id)).status).toBe('failed');
      expect(steps.mock.calls).toHaveLength(count);
      const prepId = await store.requestContext(() => store.find('courseCraftRuns', { id: revoked.id }).taskId);
      const prepTask = await store.tasks.get(prepId);
      await adminRetry(prepTask);
      expect(chat.structured.mock.calls).toHaveLength(before);
    } finally {
      uncertain.mockRestore();
      steps.mockRestore();
      enabled.mockReturnValue(true);
      key.mockRestore();
      pairing.mockRestore();
      profile.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});
