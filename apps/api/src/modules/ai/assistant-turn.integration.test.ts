import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { beforeAll,afterAll,afterEach,describe,it,expect,vi } from 'vitest';
import request from 'supertest';
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

describe('ordinary assistant durable turns and immutable publication context',()=>{
  const directory=mkdtempSync(join(tmpdir(),'study-assistant-turns-'));
  const names=['NODE_ENV','STUDY_STORAGE','DATABASE_URL','STUDY_DATA_DIR','STUDY_WORKER_ENABLED','STUDY_SEED_FOUNDATION','XIAOJIU_CHAT_ENABLED'] as const;
  const prior=Object.fromEntries(names.map(n=>[n,process.env[n]]));
  let app:any,store:any,worker:any,chat:any,ai:any,parent:any,other:any,pg:Pool|undefined,schema:string|undefined;
  const base=(id:string)=>'/ai/assistant/sessions/'+id;
  async function call(method:'get'|'post',path:string,body?:unknown,actor=parent,status=method==='post'?201:200,target=app){
    let q=request(target.getHttpServer())[method]('/api'+path);if(actor)q=q.set('Authorization','Bearer '+actor.token);if(body!==undefined)q=q.send(body as object);return (await q.expect(status)).body.data;
  }
  async function boot(){const {AppModule}=require('../../../dist/apps/api/src/app.module.js');app=await NestFactory.create(AppModule,{logger:false});app.setGlobalPrefix('api');await app.init();
    store=app.get(require('../../../dist/apps/api/src/infrastructure/in-memory-store.service.js').InMemoryStoreService);
    worker=app.get(require('../../../dist/apps/api/src/modules/ai/assistant-turn-worker.service.js').AssistantTurnWorkerService);
    chat=app.get(require('../../../dist/apps/api/src/modules/ai/xiaojiu-chat.service.js').XiaojiuChatService);ai=app.get(require('../../../dist/apps/api/src/modules/ai/ai.service.js').AiService);}
  beforeAll(async()=>{
    let driver='sqlite';const url=process.env.STUDY_TEST_ASSISTANT_TURN_POSTGRES_URL;if(url){pg=new Pool({connectionString:url});expect((await pg.query('SELECT current_database() AS name')).rows[0].name).toBe('study_agent_qa');schema='study_qa_assistant_'+randomUUID().replace(/-/g,'');await pg.query('CREATE SCHEMA "'+schema+'"');const scoped=new URL(url);scoped.searchParams.set('options','-c search_path='+schema);process.env.DATABASE_URL=scoped.toString();driver='postgres';}
    Object.assign(process.env,{NODE_ENV:'development',STUDY_STORAGE:driver,STUDY_DATA_DIR:directory,STUDY_WORKER_ENABLED:'false',STUDY_SEED_FOUNDATION:'false',XIAOJIU_CHAT_ENABLED:'true'});
    await boot();parent=await call('post','/auth/register',{principal:'assistant-parent@local.test',credential:'Assistant-QA-only-20261025'},null);other=await call('post','/auth/register',{principal:'assistant-other@local.test',credential:'Assistant-QA-only-20261025'},null);
  });
  afterEach(()=>vi.restoreAllMocks());
  afterAll(async()=>{await app?.close();if(pg){if(!/^study_qa_assistant_[a-f0-9]{32}$/.test(schema??''))throw Error('Unsafe QA schema');await pg.query('DROP SCHEMA "'+schema+'" CASCADE');await pg.end();}
    for(const[n,v]of Object.entries(prior)){if(v===undefined)delete process.env[n];else process.env[n]=v;}rmSync(directory,{recursive:true,force:true});});
  const child=async(actor=parent)=>(await call('post','/students',{nickname:'匿名测试学习者',grade:3,preferredSessionMinutes:15,defaultVersionMap:{math:'',chinese:'',english:''}},actor)).profile;
  async function open(actor=parent,extra:Record<string,unknown>={}){const studentId='studentId' in extra?extra.studentId:(await child(actor)).id;return call('post','/ai/assistant/sessions',{userRole:'parent',studentId,pageContext:'review',...extra},actor);}
  async function input(session:any,actor=parent,extra:object={}){const c=await call('get',base(session.id)+'/context',undefined,actor);return {requestKey:randomUUID(),message:'请根据已有证据说明下一步。',modelId:'deepseek-v4-flash',contextVersion:c.contextVersion,...extra};}
  const reply=()=>vi.spyOn(chat,'reply').mockResolvedValue({reply:'先比较已有条件，再用一个新情境验证。',evidenceIds:[],modelId:'deepseek-v4-flash',modelName:'Synthetic assistant model'});
  const read=(s:any,t:any)=>call('get',base(s.id)+'/turns/'+t.id);
  it('links two practice questions to an accessible explanation without exposing hints, keys or creating formal evidence',async()=>{
    const actor=await call('post','/auth/register',{principal:'feedback-'+randomUUID()+'@local.test',credential:'Assistant-QA-only-20261025'},null);
    const session=await open(actor,{studentId:null,subject:null,pageContext:'studio'}),path=base(session.id);
    const formal=()=>store.requestContext(()=>JSON.stringify(['diagnosticResponses','diagnosticReports','practiceAttempts','masteryEstimates'].map(name=>store.inspect(name))));
    const before=await formal();
    const request=(body:any)=>call('post',path+'/turns',body,actor);
    const finish=async(turn:any)=>{
      expect(await worker.runNext()).toBe(true);
      const done=await call('get',path+'/turns/'+turn.id,undefined,actor);
      expect(done.status).toBe('completed');
      return done.assistantMessageId;
    };
    const mock=reply();
    const source=await finish(await request(await input(session,actor)));
    const example={messageId:source,action:'example'};
    const exampleId=await finish(await request(await input(session,actor,{feedback:example})));
    expect(JSON.parse((mock.mock.calls[1][0] as any).context).priorExplanation).toContain('先比较已有条件');
    const feedback={messageId:exampleId,action:'practice'};
    const {transfer,...one}=require('../../../../../scripts/qa/classroom-board-fixture.cjs').classroomQuickCheckFixture();
    const questions=[{...one,hint:'先看条件。'},{...transfer,hint:'再看路线。'}];
    mock.mockResolvedValueOnce({reply:'试着比较两个情境。',evidenceIds:[],sourceKeys:[],modelId:'deepseek-v4-flash',modelName:'synthetic',quickQuestions:questions});
    const body=await input(session,actor,{feedback}),turn=await request(body);
    expect((await request(body)).id).toBe(turn.id);
    await call('post',path+'/turns',{...body,feedback:example},actor,409);
    const messageId=await finish(turn),endpoint=path+'/quick-questions';
    const messages=async()=>(await call('get',path+'/messages/page',undefined,actor)).messages;
    const result=(await messages()).find((m:any)=>m.id===messageId);
    expect(result.feedback).toEqual(feedback);
    expect(result.quickQuestions).toHaveLength(2);
    expect(JSON.stringify(result)).not.toMatch(/correctIndex|explanation|optionFeedback|hint/);
    const hidden=await store.requestContext(()=>{
      const {accountRecords,portableRecords}=require('../../../dist/apps/api/src/modules/privacy/privacy-records.js');
      return portableRecords(accountRecords(store,actor.user.id,actor.user.principal),actor.user.id);
    });
    expect(JSON.stringify(hidden)).not.toContain(one.optionFeedback[0]);
    const hint={messageId,questionId:result.quickQuestions[0].id,requestKey:randomUUID(),action:'hint'};
    await call('post',endpoint,hint,parent,404);
    expect((await call('post',endpoint,hint,actor)).quickQuestions[0].hint).toBe(questions[0].hint);
    const answer={...hint,requestKey:randomUUID(),action:'answer',selectedIndex:0};
    const first=await call('post',endpoint,answer,actor);
    expect(first.quickQuestions[0].answer).toMatchObject({correct:false,hintUsed:true,optionFeedback:one.optionFeedback[0]});
    expect(JSON.stringify(first)).not.toContain(one.optionFeedback[1]);
    expect(await call('post',endpoint,answer,actor)).toEqual(first);
    await call('post',endpoint,{...answer,requestKey:randomUUID(),selectedIndex:1},actor,409);
    const second=await call('post',endpoint,{...answer,questionId:result.quickQuestions[1].id,requestKey:randomUUID()},actor);
    expect(second.quickQuestions[1].answer).toMatchObject({correct:true,hintUsed:false});
    expect((await messages()).find((m:any)=>m.id===messageId).quickQuestions).toEqual(second.quickQuestions);
    await store.transaction(()=>{store.find('assistantMessages',{id:exampleId}).reviewStatus='pending';});
    await call('post',endpoint,answer,actor,404);
    await call('post',path+'/turns',{...body,requestKey:randomUUID()},actor,404);
    expect(await formal()).toBe(before);
    expect(mock).toHaveBeenCalledTimes(3);
  });
  it('requires a separate HTTPS grant and binds the selected desktop model to the confirmed adult and request', async () => {
    const origin = 'https://study.example.test';
    const owner = await call('post', '/auth/register', {
      principal: 'project-https@local.test', credential: 'Project-QA-only-20261215',
    }, null);
    vi.stubEnv('CORS_ORIGINS', origin);
    const grant = require('../../../dist/apps/api/src/modules/ai/xiaojiu-project.js');
    const http = require('../../../dist/apps/api/src/modules/ai/portal-http.js');
    const portal = require('../../../dist/apps/api/src/modules/ai/xiaojiu-portal.js');
    const binding = { generation: randomUUID(), portal: 'project', httpsProject: false };
    vi.spyOn(grant, 'desktopAuthorization').mockImplementation(id => id === owner.user.id ? binding : null);
    vi.spyOn(http, 'portalCredential').mockReturnValue('synthetic-credential');
    const dispatch = vi.spyOn(portal, 'portalReply').mockImplementation(async (_owner, prepared: any, _signal, check: any) => {
      expect(prepared.portalRequest.desktopModelId).toBe('gpt-6.3-astra');
      await check();
      return { reply: '先找出两个条件。', portalLink: { conversationId: randomUUID(), remoteId: randomUUID(), lastRef: randomUUID() } };
    });
    try {
      const session = await open(owner, { studentId: null, pageContext: 'studio' });
      const command = await input(session, owner, { modelId: 'personal-portal-project', desktopModelId: 'gpt-6.3-astra' });
      const post = (body: object, expected: number, actor = owner, source = origin) =>
        request(app.getHttpServer()).post('/api' + base(session.id) + '/turns')
          .set('Authorization', 'Bearer ' + actor.token).set('Origin', source)
          .set('x-study-actor', actor.user.id).set('x-study-project', 'confirm-project').send(body).expect(expected);
      await post(command, 403);
      binding.httpsProject = true;
      await post(command, 403, other);
      await post(command, 403, owner, 'https://other.example.test');
      await post({ ...command, modelId: 'auto' }, 400);
      const turn = (await post(command, 201)).body.data;
      await post({ ...command, desktopModelId: 'another' }, 409);
      expect(await worker.runNext()).toBe(true);
      const result = () => call('get', base(session.id) + '/turns/' + turn.id, undefined, owner);
      expect(await result()).toMatchObject({ status: 'completed', desktopModelId: 'gpt-6.3-astra',
        projectReceipt: { requestedModelId: 'gpt-6.3-astra', runtimeModelId: null } });
      binding.generation = randomUUID();
      expect(await result()).not.toHaveProperty('projectReceipt');
      expect(dispatch).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  const control=(s:any,t:any,action:string)=>call('post',base(s.id)+'/turns/'+t.id+'/'+action,{generation:t.task.generation,version:t.task.version});
  async function practice(){const student=await child(),childId=student.id,practice='practice-'+randomUUID(),question='question-'+randomUUID();
    const binding=await store.requestContext(()=>store.find('bindings',{studentId:childId,parentUserId:parent.user.id,status:'active'}).id);
    await store.transaction(()=>{
      store.append('diagnosticPlans',{id:practice+'-plan',studentId:childId,subject:'math',status:'active',createdAt:new Date().toISOString(),summary:'核对条件后做独立新题。',actions:[],evidenceIds:[]});
      store.append('practiceSessions',{id:practice,studentId:childId,subject:'math',planId:practice+'-plan',status:'in_progress',atomId:'synthetic-atom',questionIds:[question],snapshots:[{id:question,stem:'匿名积木：先整理数量与目标。',answer:731,analysis:'PRIVATE_SCORING_REFERENCE',answerSchema:{gradingConfig:{private:'PRIVATE_KEY'},mode:'numeric_blank'}}],drafts:{}});});
    const session=await open(parent,{userRole:'student',studentId:childId,subject:'math',pageContext:'mission',contextRefType:'practice',contextRefId:practice,contextItemId:question});return {child:childId,practice,question,binding,session};
  }
  it('queues once, returns a public view, freezes model resolution and saves one validated pair',async()=>{
    const s=await open(parent,{studentId:null}),c=await input(s),mock=reply(),t=await call('post',base(s.id)+'/turns',c);
    expect(t.status).toBe('queued');expect(JSON.stringify(t)).not.toMatch(/prepared|authorization|contextJson|inputHash|commandHash|taskId/);
    expect((await call('post',base(s.id)+'/turns',c)).id).toBe(t.id);expect(mock).not.toHaveBeenCalled();
    await worker.runNext();const done=await read(s,t);expect(done.status).toBe('completed');expect(done.assistantMessageId).toBeTruthy();
    const messages=await call('get',base(s.id)+'/messages');expect(messages).toHaveLength(2);expect(messages[1].modelId).toBe('deepseek-v4-flash');expect(mock).toHaveBeenCalledTimes(1);
    const models=app.get(require('../../../dist/apps/api/src/modules/ai/xiaojiu-models.service.js').XiaojiuModelsService);vi.spyOn(models,'resolve').mockImplementation(()=>{throw Error('catalog changed');});
    expect((await call('post',base(s.id)+'/turns',c)).assistantMessageId).toBe(done.assistantMessageId);
    await call('post',base(s.id)+'/turns',{...c,modelId:'gpt-6.1-sol'},parent,409);expect(await worker.runNext()).toBe(false);
  });
  it('moderates only a submitted answer, freezes queued reuse and checks access again after restart',async()=>{
    const reviewer=await call('post','/auth/register',{principal:'feedback-reviewer@local.test',credential:'Synthetic-review-20261215'},null);
    await store.transaction(()=>{store.find('users',{id:reviewer.user.id}).role='admin';});
    const endpoint='/ai/reply-reviews', queue=()=>call('get',endpoint,undefined,reviewer);
    const s=await open(other), url=base(s.id), mock=reply(), post=async()=>call('post',url+'/turns',await input(s,other),other);
    const t=await post();
    await worker.runNext();
    const done=await call('get',url+'/turns/'+t.id,undefined,other), pending=await post();
    const body={sessionId:s.id,messageId:done.assistantMessageId,category:'incorrect'}, decision=endpoint+'/'+body.messageId;
    await call('post',endpoint,body,parent,404);
    await call('post',endpoint,{...body,messageId:done.userMessageId},other,404);
    await call('post',endpoint,{...body,content:'forged'},other,400);
    await call('get',endpoint,undefined,parent,403);
    expect(await queue()).toEqual([]);
    const stats=await call('get','/admin/analytics/ai-quality',undefined,reviewer);
    expect(JSON.stringify(stats)).not.toContain('新情境');
    for(let n=0;n<2;n++)expect(await call('post',endpoint,body,other)).toEqual({status:'pending'});
    expect(await queue()).toEqual([{id:body.messageId,category:'incorrect',submittedAt:expect.any(String),content:'先比较已有条件，再用一个新情境验证。'}]);
    expect(JSON.stringify(await call('get',url+'/messages/page',undefined,other))).not.toMatch(/新情境|moderation|incorrect/);
    await worker.runNext();
    expect((await call('get',url+'/turns/'+pending.id,undefined,other)).status).toBe('failed');
    expect(mock).toHaveBeenCalledTimes(1);
    await app.close();
    await boot();
    expect(await queue()).toHaveLength(1);
    await call('post',decision,{action:'withdraw'},other,403);
    for(let n=0;n<2;n++)expect(await call('post',decision,{action:'withdraw'},reviewer)).toEqual({status:'withdrawn'});
    await call('post',decision,{action:'restore'},reviewer,409);
    expect(await queue()).toEqual([]);
    expect((await call('get',url+'/messages',undefined,other))[1]).toMatchObject({reviewStatus:'withdrawn',content:'这条回答已撤回。'});
    const {portableRecords}=require('../../../dist/apps/api/src/modules/privacy/privacy-records.js');
    const {portalIncludesHiddenReply}=require('../../../dist/apps/api/src/modules/ai/reply-review.js');
    const archive=await store.requestContext(()=>{
      const sessionId=s.id;
      const turns=store.select('assistantTurns',{sessionId});
      const linked=turns.map((row:any)=>row.id===done.id ? {...row,portalLink:{conversationId:'desktop-only'}} : row);
      const messages=store.select('assistantMessages',{sessionId});
      const context={select:(name:string)=>name==='assistantMessages'?messages:linked};
      expect(portalIncludesHiddenReply(context,s.id,'desktop-only')).toBe(true);
      expect(portalIncludesHiddenReply(context,s.id,'new-conversation')).toBe(false);
      return portableRecords({assistantSessions:store.select('assistantSessions',{id:sessionId}),assistantTurns:linked,assistantMessages:messages,
        aiInsights:store.select('aiInsights',{sourceId:s.id})},other.user.id);
    });
    expect(JSON.stringify(archive)).not.toMatch(/新情境|moderation|reviewedBy|desktop-only/);
    expect(archive.assistantMessages[1].reviewStatus).toBe('withdrawn');
    const again=reply(), next=await post();
    await worker.runNext();
    expect(again).toHaveBeenCalledWith(expect.objectContaining({history:[]}));
    const messageId=(await call('get',url+'/turns/'+next.id,undefined,other)).assistantMessageId;
    await call('post',endpoint,{...body,messageId},other);
    expect(await queue()).toHaveLength(1);
    await store.transaction(()=>{store.find('bindings',{studentId:s.studentId,parentUserId:other.user.id}).status='inactive';});
    expect(await queue()).toEqual([]);
    await call('post',endpoint+'/'+messageId,{action:'restore'},reviewer,404);
  });

  it('attributes both messages and analysis to the resolved API, isolates history and never retries refusals',async()=>{
    const {configureDeepSeek}=require('../../../dist/apps/api/src/modules/ai/assistant-connections.js');
    const platformKey='synthetic-platform-key',personalKey='synthetic-private-key';
    vi.stubEnv('DEEPSEEK_API_KEY',platformKey);
    vi.stubEnv('STUDY_API_DEFAULT','true');
    configureDeepSeek(parent.user.id,{key:personalKey});
    const upstream=vi.fn<typeof fetch>();
    vi.stubGlobal('fetch',upstream);
    try{
      const s=await open(parent,{studentId:null,pageContext:'studio'}), api=ai.modelCatalog().models.find((row:any)=>row.providerKey==='api');
      const path=base(s.id),messages=()=>call('get',path+'/messages');
      const send=async(modelId:string,message:string)=>{
        const command=await input(s,parent,{modelId,message});
        const turn=await call('post',path+'/turns',command);
        await worker.runNext();
        return read(s,turn);
      };
      const response=(value:object)=>Response.json({choices:[{message:{content:JSON.stringify(value)},finish_reason:'stop'}]});
      upstream.mockResolvedValueOnce(response({reply:'先从平台举例开始。',evidenceIds:[]}))
        .mockResolvedValueOnce(response({reply:'再从个人例子开始。'}));
      const first=await send('auto','平台合成问题甲'),second=await send('personal-deepseek','个人合成问题乙');
      const rows=await messages();
      expect(rows).toHaveLength(4);
      for(const [turn,modelId,providerKey,index] of [[first,api.id,'api',0],[second,'personal-deepseek','personal',2]] as const){
        expect(turn).toMatchObject({status:'completed',source:'direct-api',modelId});
        for(const row of rows.slice(index,index+2))expect(row).toMatchObject({source:'direct-api',modelId,modelName:turn.modelName});
        const insight=await store.requestContext(()=>store.find('aiInsights',{sourceType:'assistant',sourceId:s.id,
          'payload.structuredResult.assistantMessageId':turn.assistantMessageId}));
        expect(insight.payload).toMatchObject({source:'direct-api',structuredResult:{providerKey,model:modelId,
          modelName:turn.modelName,userMessageId:turn.userMessageId,assistantMessageId:turn.assistantMessageId}});
        expect(JSON.stringify([turn,rows,insight])).not.toMatch(/synthetic-(platform|private)-key/);
      }
      expect(String(upstream.mock.calls[1][1]?.body)).not.toContain('平台合成问题甲');
      for(const [model,status,code] of [['auto',403,'assistant_api_rejected'],['personal-deepseek',429,'assistant_api_rate_limited']] as const){
        upstream.mockResolvedValueOnce(Response.json({error:'private-provider-payload'},{status}));
        const failed=await send(model,'测试失败响应');
        expect(failed).toMatchObject({status:'failed',task:{errorCode:code}});
        expect(JSON.stringify(failed)).not.toContain('private-provider-payload');
        expect(await worker.runNext()).toBe(false);
      }
      expect(String(upstream.mock.calls[2][1]?.body)).not.toContain('个人合成问题乙');
      expect(upstream.mock.calls.map(([,init])=>new Headers(init?.headers).get('authorization')))
        .toEqual([platformKey,personalKey,platformKey,personalKey].map(k=>'Bearer '+k));
      expect(await messages()).toHaveLength(4);
    }finally{
      configureDeepSeek(parent.user.id,{key:null});
      vi.unstubAllEnvs();vi.unstubAllGlobals();
    }
  });
  it('freezes the platform default for a legacy request without modelId even when a compatibility client is configured',async()=>{
    const s=await open(parent,{studentId:null}),mock=reply(),legacyCall=vi.fn().mockRejectedValue(new Error('Synthetic legacy provider must remain unused'));
    const oldClient=(ai as any).client;(ai as any).client={chat:{completions:{create:legacyCall}}};
    try{
      const command={message:'请根据现有证据安排下一步。',requestKey:randomUUID()};
      const result=await call('post',base(s.id)+'/messages',command);
      expect(result.source).toBe('xiaojiu');expect(result.modelId).toBe('deepseek-v4-flash');expect(legacyCall).not.toHaveBeenCalled();expect(mock).toHaveBeenCalledTimes(1);
      expect(mock.mock.calls[0][0]).toMatchObject({modelId:'deepseek-v4-flash'});
      const models=app.get(require('../../../dist/apps/api/src/modules/ai/xiaojiu-models.service.js').XiaojiuModelsService);
      vi.spyOn(models,'resolve').mockImplementation(()=>{throw new Error('Changed catalog must not affect the original default command');});
      const replay=await call('post',base(s.id)+'/messages',command);
      expect(replay.reply).toBe(result.reply);expect(replay.modelId).toBe('deepseek-v4-flash');expect(mock).toHaveBeenCalledTimes(1);
    }finally{(ai as any).client=oldClient;}
  });
  it('uses the explicit rules source when models are disabled and never selects a configured legacy client',async()=>{
    const s=await open(parent,{studentId:null}),mock=reply(),legacyCall=vi.fn().mockRejectedValue(new Error('Synthetic legacy provider must remain unused'));
    const oldClient=(ai as any).client;(ai as any).client={chat:{completions:{create:legacyCall}}};
    vi.spyOn(chat,'enabled','get').mockReturnValue(false);
    try{
      const result=await call('post',base(s.id)+'/messages',{message:'请根据原证据说明下一步。',requestKey:randomUUID()});
      expect(result.source).toBe('rules');expect(result.modelId).toBeNull();expect(mock).not.toHaveBeenCalled();expect(legacyCall).not.toHaveBeenCalled();
    }finally{(ai as any).client=oldClient;}
  });
  it('reads only the bounded public model check, keeps failures selectable and creates no assistant output',async()=>{
    const modelModule=require('../../../dist/apps/api/src/modules/ai/xiaojiu-models.service.js'),proof=require('../../../dist/apps/api/src/modules/ai/xiaojiu-model-qualification.js');
    const transport=require('../../../dist/apps/api/src/modules/ai/xiaojiu-text-transport.js'),upstream='http://127.0.0.1:1/anonymous-check-control/responses';
    vi.spyOn(transport,'textProviderConfiguration').mockReturnValue({provider:'fixture',upstream,environment:{PRIVATE_TEST_KEY:'SYNTHETIC_AUTH_NEVER_PUBLIC'},disabledMcp:[]});
    const models=app.get(modelModule.XiaojiuModelsService),catalog=models.catalog(),provider=reply(),file=join(directory,'public-check-fixture.json');
    const previous=process.env.XIAOJIU_MODEL_QUALIFICATION,completed=Date.now()-1000;
    const receipt=proof.sealModelQualification({version:1,kind:'xiaojiu-text-qualification',selection:'complete-current-application-catalog',status:'complete',
      startedAt:new Date(completed-1000).toISOString(),completedAt:new Date(completed).toISOString(),catalogFingerprint:proof.modelCatalogFingerprint(catalog),
      connectionFingerprint:proof.modelConnectionFingerprint({provider:'fixture',upstream,profile:modelModule.codexHomeDirectory()}),sourceReceiptSha256:'a'.repeat(64),
      models:catalog.models.map((model:any)=>({id:model.id,status:model.id==='claude-opus-5'?'failed':'passed',completedAt:new Date(completed).toISOString(),
        attempts:[{attempt:1,status:model.id==='claude-opus-5'?'failed':'passed',elapsedMs:1,...(model.id==='claude-opus-5'?{failureKind:'provider-error'}:{})}]}))});
    writeFileSync(file,JSON.stringify(receipt));process.env.XIAOJIU_MODEL_QUALIFICATION=file;
    try{
      await call('get','/ai/model-usage',undefined,null,401);
      await call('get','/ai/model-usage',undefined,parent,403);
      await call('get','/ai/models',undefined,null,401);
      const result=await call('get','/ai/models');
      expect(result.textCheck).toMatchObject({passed:catalog.models.length-1,failed:1,unknown:0,allModelsPassed:false});
      expect(result.models.find((model:any)=>model.id==='claude-opus-5').textCheck.status).toBe('failed');
      expect(models.resolve('claude-opus-5').id).toBe('claude-opus-5');
      const serialized=JSON.stringify(result);for(const privateValue of [file,upstream,'SYNTHETIC_AUTH_NEVER_PUBLIC'])expect(serialized).not.toContain(privateValue);
      writeFileSync(file,'{"tampered":true}');const invalid=await call('get','/ai/models');
      expect(invalid.models).toHaveLength(catalog.models.length);expect(invalid.textCheck).toMatchObject({unknown:catalog.models.length,allModelsPassed:null,reason:'report-invalid'});
      expect(provider).not.toHaveBeenCalled();
    }finally{if(previous===undefined)delete process.env.XIAOJIU_MODEL_QUALIFICATION;else process.env.XIAOJIU_MODEL_QUALIFICATION=previous;}
  });
  it('serializes concurrent creation from two application instances and isolates other owners',async()=>{
    const s=await open(),c=await input(s),{AppModule}=require('../../../dist/apps/api/src/app.module.js'),second=await NestFactory.create(AppModule,{logger:false});second.setGlobalPrefix('api');await second.init();
    try{const results=await Promise.all([call('post',base(s.id)+'/turns',c),call('post',base(s.id)+'/turns',c,parent,201,second)]);expect(results[0].id).toBe(results[1].id);
      await call('post',base(s.id)+'/turns',{...c,requestKey:randomUUID()},parent,409);
      await call('get',base(s.id)+'/turns/'+results[0].id,undefined,other,404);await call('get',base(s.id)+'/messages/page',undefined,other,404);
      await control(s,results[0],'cancel');expect((await read(s,results[0])).status).toBe('cancelled');
    }finally{await second.close();}
  });
  it('cancels queued work without a message and retries the original command with a new generation',async()=>{
    const s=await open(),c=await input(s),t=await call('post',base(s.id)+'/turns',c),mock=reply();
    const cancelled=await control(s,t,'cancel');expect(cancelled.status).toBe('cancelled');expect(await worker.runNext()).toBe(false);expect(mock).not.toHaveBeenCalled();
    const retry=await control(s,cancelled,'retry');expect(retry.task.generation).toBe(cancelled.task.generation+1);expect(retry.message).toBe(c.message);
    await worker.runNext();expect((await read(s,t)).status).toBe('completed');expect(await call('get',base(s.id)+'/messages')).toHaveLength(2);
  });
  it('acknowledges running cancellation and fences the late provider result',async()=>{
    const s=await open(),t=await call('post',base(s.id)+'/turns',await input(s));let release!:()=>void,entered!:()=>void;
    const gate=new Promise<void>(r=>release=r),arrival=new Promise<void>(r=>entered=r);vi.spyOn(chat,'reply').mockImplementation(async()=>{entered();await gate;return {reply:'这份迟到回答不能发布。',evidenceIds:[],modelId:'deepseek-v4-flash',modelName:'Synthetic'};});
    const running=worker.runNext();try{await arrival;const active=await read(s,t),cancelled=await control(s,active,'cancel');expect(cancelled.status).toBe('cancelling');release();await running;
      expect((await read(s,t)).status).toBe('cancelled');expect(await call('get',base(s.id)+'/messages')).toHaveLength(0);
    }finally{release();await running;}
  });
  it('rejects a changed first answer rather than retroactively recording assistance',async()=>{
    const f=await practice(),c=await input(f.session),t=await call('post',base(f.session.id)+'/turns',c);let release!:()=>void,entered!:()=>void;
    const gate=new Promise<void>(r=>release=r),arrival=new Promise<void>(r=>entered=r);vi.spyOn(chat,'reply').mockImplementation(async(cmd:any)=>{expect(cmd.context).not.toContain('PRIVATE_SCORING_REFERENCE');expect(cmd.context).not.toContain('731');entered();await gate;return {reply:'先核对条件再解释。',evidenceIds:[],modelId:'deepseek-v4-flash',modelName:'Synthetic'};});
    const running=worker.runNext();try{await arrival;await store.transaction(()=>store.append('practiceAttempts',{id:'first-'+randomUUID(),sessionId:f.practice,questionId:f.question,attempt:1,status:'answered',correct:true,hintLevel:0,answer:731,at:new Date().toISOString()}));release();await running;
      const done=await read(f.session,t);expect(done.status).toBe('failed');expect(done.task.errorCode).toBe('assistant_context_changed');expect(await call('get',base(f.session.id)+'/messages')).toHaveLength(0);
      await store.requestContext(()=>expect(store.select('practiceHints',{sessionId:f.practice})).toHaveLength(0));
      await call('post',base(f.session.id)+'/turns/'+t.id+'/retry',{generation:done.task.generation,version:done.task.version},parent,409);
    }finally{release();await running;}
  });
  it('does not revive work after the original binding is revoked and a different binding is granted',async()=>{
    const f=await practice(),t=await call('post',base(f.session.id)+'/turns',await input(f.session));let release!:()=>void,entered!:()=>void;
    const gate=new Promise<void>(r=>release=r),arrival=new Promise<void>(r=>entered=r);vi.spyOn(chat,'reply').mockImplementation(async()=>{entered();await gate;return {reply:'只给当前下一步提示。',evidenceIds:[],modelId:'deepseek-v4-flash',modelName:'Synthetic'};});
    const running=worker.runNext();try{await arrival;await store.transaction(()=>{store.find('bindings',{id:f.binding}).status='inactive';store.append('bindings',{id:'new-'+randomUUID(),parentUserId:parent.user.id,studentId:f.child,status:'active',relation:'guardian'});});release();await running;
      const done=await read(f.session,t);expect(done.status).toBe('failed');expect(await call('get',base(f.session.id)+'/messages')).toHaveLength(0);
      await call('post',base(f.session.id)+'/turns/'+t.id+'/retry',{generation:done.task.generation,version:done.task.version},parent,403);
    }finally{release();await running;}
  });
  it('reads all historical messages through bounded pages and binds a search cursor to its session and query',async()=>{
    const s=await open(),foreign=await open(other);
    await store.transaction(()=>{for(let i=0;i<75;i++)store.append('assistantMessages',{id:'history-'+String(i).padStart(3,'0'),sessionId:s.id,sender:i%2?'assistant':'user',content:i%10===0?'needle '+i:'匿名历史 '+i,createdAt:'2026-10-24T10:00:00.000Z'});store.append('assistantMessages',{id:'foreign-message',sessionId:foreign.id,sender:'user',content:'FOREIGN_PRIVATE_NEEDLE',createdAt:'2026-10-24T10:00:00.000Z'});});
    expect(await call('get',base(s.id)+'/messages')).toHaveLength(50);let cursor:string|null=null;const ids:string[]=[];
    do{const p=await call('get',base(s.id)+'/messages/page?pageSize=17'+(cursor?'&cursor='+encodeURIComponent(cursor):''));ids.push(...p.messages.map((m:any)=>m.id));cursor=p.nextCursor;}while(cursor);
    expect(ids).toHaveLength(75);expect(new Set(ids).size).toBe(75);
    expect(ids.slice(0,3)).toEqual(['history-074','history-073','history-072']);
    const first=await call('get',base(s.id)+'/messages/page?query=needle&pageSize=3');expect(first.nextCursor).toBeTruthy();
    await call('get',base(s.id)+'/messages/page?query=changed&cursor='+encodeURIComponent(first.nextCursor),undefined,parent,400);
    await call('get',base(s.id)+'/messages/page?pageSize=51',undefined,parent,400);
    const history=await call('get','/ai/assistant/history?query=needle');expect(JSON.stringify(history)).not.toContain('FOREIGN_PRIVATE_NEEDLE');expect(history.sessions.find((r:any)=>r.sessionId===s.id).messageCount).toBe(75);
  });
  it('scopes history before searching and paging while retaining the owner-wide search', async () => {
    const profile = await child(), sibling = await child();
    const math = { studentId: profile.id, subject: 'math' };
    const marker = 'scope-' + randomUUID();
    const { first, second, self } = await store.transaction(() => {
      const seed = (scope: object, actor = parent) =>
        ai.openAssistantSession({ userRole: 'parent', pageContext: 'review', ...scope }, actor.user);
      const first = seed(math), second = seed({ ...math, pageContext: 'student_home' });
      const english = seed({ ...math, subject: 'english' });
      const otherProfile = seed({ ...math, studentId: sibling.id });
      const adult = { studentId: null, subject: null, pageContext: 'studio' };
      const self = seed(adult), foreign = seed(adult, other);
      [first, second, english, otherProfile, self, foreign].forEach((session, i) => {
        store.append('assistantMessages', { id: randomUUID(), sessionId: session.id, sender: 'user',
          content: marker + '-' + i, createdAt: new Date(2026, 9, i + 1).toISOString() });
      });
      return { first, second, self };
    });
    const path = '/ai/assistant/history?query=' + marker;
    const scoped = path + '&' + new URLSearchParams(math) + '&pageSize=1';
    expect(await call('get', scoped)).toMatchObject({ total: 2, page: 1, sessions: [{ sessionId: second.id }] });
    expect(await call('get', scoped + '&page=2')).toMatchObject({ total: 2, page: 2, sessions: [{ sessionId: first.id }] });
    expect(await call('get', path + '&audience=self')).toMatchObject({ total: 1, sessions: [{ sessionId: self.id }] });
    expect((await call('get', path)).total).toBe(5);
    await call('get', scoped + '&audience=self', undefined, parent, 400);
    await call('get', path + '&studentId=' + profile.id, undefined, parent, 400);
    await call('get', scoped, undefined, other, 403);
  });
  it('retains one queued command over a cold restart and rejects the expired worker lease',async()=>{
    const s=await open(),c=await input(s),t=await call('post',base(s.id)+'/turns',c),old=await store.tasks.claim(['assistant.turn.reply'],100);
    expect(old.id).toBeTruthy();await app.close();await new Promise(r=>setTimeout(r,120));await boot();reply();
    expect((await call('post',base(s.id)+'/turns',c)).id).toBe(t.id);await worker.runNext();expect((await read(s,t)).status).toBe('completed');
    await expect(store.transaction(()=>{store.find('assistantTurns',{id:t.id}).message='OLD_WORKER_LEAK';},{id:old.id,token:old.leaseToken})).rejects.toThrow();
    expect((await read(s,t)).message).toBe(c.message);expect(await call('get',base(s.id)+'/messages')).toHaveLength(2);
  });
  it('exports public turns but removes frozen scoring, authorization and worker commands from portable records',async()=>{
    const f=await practice(),t=await call('post',base(f.session.id)+'/turns',await input(f.session));reply();await worker.runNext();expect((await read(f.session,t)).status).toBe('completed');
    await store.requestContext(()=>{const {portableRecords,accountRecords,studentRecords}=require('../../../dist/apps/api/src/modules/privacy/privacy-records.js');
      const selected=accountRecords(store,parent.user.id,parent.user.principal),portable=portableRecords(selected,parent.user.id),row=portable.assistantTurns.find((r:any)=>r.id===t.id);
      expect(row.message).toBe(t.message);expect(JSON.stringify(row)).not.toMatch(/PRIVATE_SCORING_REFERENCE|PRIVATE_KEY|prepared|authorization|inputHash|commandHash|taskId|requestKey/);
      expect(studentRecords(store,f.child).assistantTurns.some((r:any)=>r.id===t.id)).toBe(true);
    });
  });
  it('keeps cancelled and failed questions searchable without inventing a saved assistant reply',async()=>{
    const s=await open(),c=await input(s,parent,{message:'SEARCH_CANCELLED_QUESTION'}),t=await call('post',base(s.id)+'/turns',c);await control(s,t,'cancel');
    const h=await call('get','/ai/assistant/history?query=SEARCH_CANCELLED_QUESTION');expect(h.sessions).toHaveLength(1);expect(h.sessions[0].lastTurn.status).toBe('cancelled');expect(h.sessions[0].messageCount).toBe(0);
  });
  it('retains readable history but does not navigate to a deleted original activity',async()=>{
    const f=await practice(),t=await call('post',base(f.session.id)+'/turns',await input(f.session));reply();await worker.runNext();
    expect((await call('get',base(f.session.id)+'/messages/page')).location.href).toContain('question='+f.question);
    await store.transaction(()=>store.remove('practiceSessions',{id:f.practice}));
    const saved=await call('get',base(f.session.id)+'/messages/page');expect(saved.messages).toHaveLength(2);expect(saved.location.href).toBeNull();
    expect((await read(f.session,t)).status).toBe('completed');
  });
  it('preserves user-before-reply causality at the same timestamp across a page boundary',async()=>{
    const s=await open();await store.transaction(()=>store.append('assistantMessages',
      {id:'z-causal-question',sessionId:s.id,sender:'user',content:'匿名原问题',createdAt:'2026-10-25T00:00:00.000Z'},
      {id:'a-causal-answer',sessionId:s.id,sender:'assistant',content:'匿名原回答',inReplyTo:'z-causal-question',createdAt:'2026-10-25T00:00:00.000Z'}));
    const latest=await call('get',base(s.id)+'/messages/page?pageSize=1');expect(latest.messages[0].id).toBe('a-causal-answer');
    const earlier=await call('get',base(s.id)+'/messages/page?pageSize=1&cursor='+encodeURIComponent(latest.nextCursor));expect(earlier.messages[0].id).toBe('z-causal-question');
    expect(earlier.messages[0].sequence).toBeLessThan(latest.messages[0].sequence);
  });
  it('validates malformed legacy commands before replaying an old saved message pair',async()=>{
    const s=await open(),requestKey=randomUUID();await store.transaction(()=>store.append('assistantMessages',
      {id:'legacy-saved-question',sessionId:s.id,sender:'user',content:'历史原问题',requestKey,createdAt:'2026-10-25T00:00:00.000Z'},
      {id:'legacy-saved-answer',sessionId:s.id,sender:'assistant',content:'历史已保存回答',inReplyTo:'legacy-saved-question',source:'rules',createdAt:'2026-10-25T00:00:00.000Z'}));
    await call('post',base(s.id)+'/messages',{requestKey},parent,400);
    await call('post',base(s.id)+'/messages',{message:'历史原问题',requestKey,modelId:{invalid:true}},parent,400);
    await call('post',base(s.id)+'/messages',{message:'历史原问题',requestKey:'short'},parent,400);
    expect((await call('post',base(s.id)+'/messages',{message:'历史原问题',requestKey})).reply).toBe('历史已保存回答');
    expect((await call('get',base(s.id)+'/turns')).turns).toHaveLength(0);
  });
  it('rejects invalid citations and answer leaks without falling back or recording a hint',async()=>{
    const f=await practice(),t=await call('post',base(f.session.id)+'/turns',await input(f.session));
    const mock=vi.spyOn(chat,'reply').mockResolvedValue({reply:'这份回答包含731。',evidenceIds:['invented-evidence'],modelId:'deepseek-v4-flash',modelName:'Synthetic'});
    await worker.runNext();expect((await read(f.session,t)).status).toBe('failed');expect(await call('get',base(f.session.id)+'/messages')).toHaveLength(0);
    await store.requestContext(()=>expect(store.select('practiceHints',{sessionId:f.practice})).toHaveLength(0));
    const failed=await read(f.session,t);mock.mockResolvedValue({reply:'先重新核对已知条件。',evidenceIds:[],modelId:'deepseek-v4-flash',modelName:'Synthetic'});
    await control(f.session,failed,'retry');await worker.runNext();expect((await read(f.session,t)).status).toBe('completed');
    await store.requestContext(()=>expect(store.select('practiceHints',{sessionId:f.practice})).toHaveLength(1));
  });
  it('counts pending and cancelled commands once in the daily quota and permits exact replay',async()=>{
    const owner=await call('post','/auth/register',{principal:'assistant-quota@local.test',credential:'Assistant-QA-only-20261025'},null),s=await open(owner,{studentId:null}),at=new Date().toISOString();
    await store.transaction(()=>{for(let i=0;i<99;i++)store.append('assistantMessages',{id:'quota-'+i,sessionId:s.id,sender:'user',content:'合成旧提问',createdAt:at});});
    const c=await input(s,owner),t=await call('post',base(s.id)+'/turns',c,owner),cancelled=await call('post',base(s.id)+'/turns/'+t.id+'/cancel',{generation:t.task.generation,version:t.task.version},owner);
    expect(cancelled.status).toBe('cancelled');expect((await call('post',base(s.id)+'/turns',c,owner)).id).toBe(t.id);
    await call('post',base(s.id)+'/turns',{...c,requestKey:randomUUID()},owner,400);
  });
  it('the compatibility call cancels its actual latest task version when a running wait is aborted',async()=>{
    const s=await open(),controller=new AbortController();let release!:()=>void,entered!:()=>void;
    const gate=new Promise<void>(r=>release=r),arrival=new Promise<void>(r=>entered=r);vi.spyOn(chat,'reply').mockImplementation(async()=>{entered();await gate;return {reply:'这份兼容回答不能迟到发布。',evidenceIds:[],modelId:'deepseek-v4-flash',modelName:'Synthetic'};});
    const pending=ai.chat({sessionId:s.id,message:'兼容取消验证',modelId:'deepseek-v4-flash',requestKey:randomUUID(),signal:controller.signal});
    try{await arrival;controller.abort();await expect(pending).rejects.toThrow('请求取消');
      const latest=(await call('get',base(s.id)+'/turns')).turns[0];expect(latest.status).toBe('cancelling');release();
      await vi.waitFor(async()=>expect((await read(s,latest)).status).toBe('cancelled'));expect(await call('get',base(s.id)+'/messages')).toHaveLength(0);
    }finally{release();await pending.catch(()=>{});}
  });
  it('uses actual learner routes and rejects an original learning grant after disable and re-enable',async()=>{
    const f=await practice(),access=await call('post','/students/'+f.child+'/learning-access',{enabled:true,expectedVersion:0,requestKey:randomUUID(),reason:'匿名助教任务授权验证'});
    const code=await call('post','/students/'+f.child+'/learning-access/codes',{expectedVersion:access.version,requestKey:randomUUID()}),learner=await call('post','/auth/learning-code',{code:code.code},null);
    const s=await open(learner,{userRole:'student',studentId:f.child,subject:'math',pageContext:'mission',contextRefType:'practice',contextRefId:f.practice,contextItemId:f.question}),c=await input(s,learner),t=await call('post',base(s.id)+'/turns',c,learner);
    expect((await call('get',base(s.id)+'/turns/'+t.id,undefined,learner)).status).toBe('queued');
    const disabled=await call('post','/students/'+f.child+'/learning-access',{enabled:false,expectedVersion:access.version,requestKey:randomUUID(),reason:'撤回原学习授权验证'});
    const enabled=await call('post','/students/'+f.child+'/learning-access',{enabled:true,expectedVersion:disabled.version,requestKey:randomUUID(),reason:'启用新的学习授权验证'});
    const newCode=await call('post','/students/'+f.child+'/learning-access/codes',{expectedVersion:enabled.version,requestKey:randomUUID()}),current=await call('post','/auth/learning-code',{code:newCode.code},null),mock=reply();
    await worker.runNext();expect(mock).not.toHaveBeenCalled();const failed=await call('get',base(s.id)+'/turns/'+t.id,undefined,current);expect(failed.status).toBe('failed');
    await call('post',base(s.id)+'/turns/'+t.id+'/retry',{generation:failed.task.generation,version:failed.task.version},current,403);
    expect((await call('get',base(s.id)+'/messages/page',undefined,current)).messages).toHaveLength(0);
    await call('get',base(s.id)+'/turns/'+t.id,undefined,parent,404);
  });
  for(const kind of ['student','account'])it('fences an in-flight answer after actual '+kind+' deletion',async()=>{
    const credential='Assistant-QA-only-20261025',owner=await call('post','/auth/register',{principal:'assistant-delete-'+kind+'@local.test',credential},null);
    const s=await open(owner,kind==='account'?{studentId:null}:{}),t=await call('post',base(s.id)+'/turns',await input(s,owner),owner);
    const taskId=await store.requestContext(()=>store.find('assistantTurns',{id:t.id}).taskId);
    let release!:()=>void,entered!:()=>void;const gate=new Promise<void>(r=>release=r),arrival=new Promise<void>(r=>entered=r);
    vi.spyOn(chat,'reply').mockImplementation(async()=>{entered();await gate;return {reply:'删除之后不能发布这份回答。',evidenceIds:[],modelId:'deepseek-v4-flash',modelName:'Synthetic'};});
    const running=worker.runNext();try{await arrival;const target=kind==='account'?'/privacy/account':'/privacy/students/'+s.studentId,preview=await call('get',target+'/deletion-preview',undefined,owner);
      await call('post',target+'/delete',{credential,confirmation:preview.confirmation,fingerprint:preview.fingerprint,requestKey:randomUUID()},owner);
      release();await running;await store.requestContext(()=>{expect(store.select('assistantTurns',{id:t.id})).toHaveLength(0);expect(store.select('assistantMessages',{sessionId:s.id})).toHaveLength(0);});
      expect((await store.tasks.get(taskId)).state).toBe('cancelled');
    }finally{release();await running;}
  });
});
