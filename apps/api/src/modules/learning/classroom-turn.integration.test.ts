import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { beforeAll, afterAll, afterEach, describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

describe('durable classroom turns, original position and explicit teaching modes', () => {
  const directory = mkdtempSync(join(tmpdir(), 'study-turns-'));
  const names = ['NODE_ENV','STUDY_STORAGE','DATABASE_URL','STUDY_DATA_DIR','STUDY_WORKER_ENABLED','STUDY_SEED_FOUNDATION','XIAOJIU_CHAT_ENABLED','CORS_ORIGINS'] as const;
  const prior = Object.fromEntries(names.map(name => [name, process.env[name]]));
  let app: any, store: any, worker: any, chat: any, parent: any, other: any, seed: any, pg: Pool | undefined, schema: string | undefined;
  const base = (id: string) => '/learning/classroom/sessions/' + id;
  async function call(method: 'get'|'post'|'patch', path: string, body?: unknown, actor = parent, status = method === 'post' ? 201 : 200) {
    let query = request(app.getHttpServer())[method]('/api' + path);
    if (actor) query = query.set('Authorization', 'Bearer ' + actor.token);
    if (body !== undefined) query = query.send(body as object);
    return (await query.expect(status)).body.data;
  }
  async function boot() {
    const { AppModule } = require('../../../dist/apps/api/src/app.module.js');
    const { InMemoryStoreService } = require('../../../dist/apps/api/src/infrastructure/in-memory-store.service.js');
    const { ClassroomTurnWorkerService } = require('../../../dist/apps/api/src/modules/learning/classroom-turn-worker.service.js');
    const { XiaojiuChatService } = require('../../../dist/apps/api/src/modules/ai/xiaojiu-chat.service.js');
    app = await NestFactory.create(AppModule, { logger: false }); app.setGlobalPrefix('api'); await app.init();
    store = app.get(InMemoryStoreService); worker = app.get(ClassroomTurnWorkerService); chat = app.get(XiaojiuChatService);
  }
  beforeAll(async () => {
    let backend = 'sqlite'; const url = process.env.STUDY_TEST_CLASSROOM_TURN_POSTGRES_URL;
    if (url) {
      pg = new Pool({ connectionString: url }); expect((await pg.query('SELECT current_database() AS name')).rows[0].name).toBe('study_agent_qa');
      schema = 'study_qa_turns_' + randomUUID().replace(/-/g, ''); await pg.query('CREATE SCHEMA "' + schema + '"');
      const scoped = new URL(url); scoped.searchParams.set('options', '-c search_path=' + schema); process.env.DATABASE_URL = scoped.toString(); backend = 'postgres';
    }
    Object.assign(process.env, { NODE_ENV: 'development', STUDY_STORAGE: backend, STUDY_DATA_DIR: directory, STUDY_WORKER_ENABLED: 'false', STUDY_SEED_FOUNDATION: 'false', XIAOJIU_CHAT_ENABLED: 'false' });
    await boot();
    parent = await call('post', '/auth/register', { principal: 'turns-parent@local.test', credential: 'Turns-QA-only-20261025' }, null);
    other = await call('post', '/auth/register', { principal: 'turns-other@local.test', credential: 'Turns-QA-only-20261025' }, null);
    const opened = await call('post', '/learning/classroom/sessions', { lessonId: 'soc-5-1-1', useCurrentVersion: true });
    await store.requestContext(() => { seed = structuredClone(store.find('classroomSessions', { id: opened.id })); });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
  afterAll(async () => {
    await app?.close(); if (pg) { if (!/^study_qa_turns_[a-f0-9]{32}$/.test(schema ?? '')) throw new Error('Invalid owned QA schema'); await pg.query('DROP SCHEMA "' + schema + '" CASCADE'); await pg.end(); }
    for (const [name, value] of Object.entries(prior)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    rmSync(directory, { recursive: true, force: true });
  });
  async function fixture(owner = parent) {
    const row = structuredClone(seed); row.ownerUserId = owner.user.id; row.id = 'classroom_' + randomUUID(); row.revealed = 1; row.cursor = 0; row.sentenceCursor = 0;
    await store.transaction(() => store.append('classroomSessions', row)); return call('get', base(row.id), undefined, owner);
  }
  const command = (row: any, extra: object = {}) => ({ requestKey: randomUUID(), message: '请用新例子解释这个条件。', modelId: 'deepseek-v4-flash', intent: 'example',
    contentFingerprint: row.contentFingerprint, stepId: row.lesson.steps[row.cursor].id, sentenceCursor: row.sentenceCursor ?? 0,
    presentationVersion: row.presentation.version, unitId: row.presentation.tracks[row.lesson.steps[row.cursor].id].units[row.sentenceCursor ?? 0].id, ...extra });
  const structuredReply = () => ({ ...require('../../../dist/apps/api/src/modules/ai/classroom-reply-board.js').parseClassroomReplyBoard(require('../../../../../scripts/qa/classroom-board-fixture.cjs').classroomBoardFixture('[board-table]')), modelId: 'deepseek-v4-flash', modelName: 'Synthetic classroom model' });
  const reply = () => vi.spyOn(chat, 'reply').mockResolvedValue(structuredReply());
  function feedbackReply() {
    const {parseClassroomFeedback}=require('../../../dist/apps/api/src/modules/ai/classroom-feedback.js');
    const {classroomQuickCheckFixture,classroomBoardFixture}=require('../../../../../scripts/qa/classroom-board-fixture.cjs');
    return {...structuredReply(),...parseClassroomFeedback({...classroomBoardFixture(),quickCheck:classroomQuickCheckFixture()})};
  }
  const create = (row: any, input = command(row), actor = parent) => call('post', base(row.id) + '/turns', input, actor);
  const read = (row: any, turn: any, actor = parent) => call('get', base(row.id) + '/turns/' + turn.id, undefined, actor);
  const control = (row: any, turn: any, action: string, actor = parent) => call('post', base(row.id) + '/turns/' + turn.id + '/' + action, { generation: turn.task.generation, version: turn.task.version }, actor);

  const projectModel = 'teaching-portal-project';
  const projectCommand = (row: any, extra = {}) => command(row, { modelId: projectModel, intent: 'question', message: '怎样比较两个条件？', ...extra });
  async function confirmed(row: any, input: object, status = 201, actor = parent, suffix = '') {
    const result = await request(app.getHttpServer()).post('/api' + base(row.id) + '/turns' + suffix)
      .set('Authorization', 'Bearer ' + actor.token).set('Origin', 'https://study.example.test')
      .set('x-study-actor', actor.user.id).set('x-study-teaching', 'confirm-project').send(input).expect(status);
    return result.body.data;
  }
  function projectFixture(account = parent) {
    vi.stubEnv('CORS_ORIGINS', 'https://study.example.test');
    const grant = require('../../../dist/apps/api/src/modules/ai/xiaojiu-project.js');
    const http = require('../../../dist/apps/api/src/modules/ai/portal-http.js');
    const portal = require('../../../dist/apps/api/src/modules/ai/xiaojiu-portal.js');
    const generation = randomUUID(), grantSpy = vi.spyOn(grant, 'teachingAuthorization').mockImplementation(owner => owner === account.user.id ? generation : null);
    vi.spyOn(http, 'portalCredential').mockReturnValue('synthetic-credential');
    const links: any[] = [];
    const dispatch = vi.spyOn(portal, 'dispatchTeachingProject').mockImplementation(async (request: any, _text: unknown, _auth: unknown, _signal: unknown, beforeSend: any) => {
      await beforeSend();
      const portalLink = { conversationId: request.prior?.conversationId ?? randomUUID(), remoteId: request.prior?.remoteId ?? randomUUID(), lastRef: randomUUID() };
      links.push(portalLink);
      return { reply: '先找出两者共同点，再比较各自的条件。', portalLink };
    });
    return { grant, grantSpy, dispatch, links };
  }

  it('continues the same confirmed project after restart without exporting it to other classrooms, models or speech', async () => {
    const row = await fixture(), second = await fixture(), { dispatch, links } = projectFixture();
    const desktopModelId = 'gpt-6.3-astra';
    const input = projectCommand(row, { desktopModelId }), first = await confirmed(row, input);
    await confirmed(row, { ...input, desktopModelId: 'another' }, 409);
    await call('post', base(row.id) + '/turns', input, parent, 403);
    expect((await confirmed(row, input)).id).toBe(first.id);
    await worker.runNext();
    const done = await read(row, first);
    expect(done.status).toBe('completed');
    expect(done).toMatchObject({ desktopModelId, projectReceipt: { requestedModelId: desktopModelId,
      runtimeModelId: null, sessionRef: links[0].remoteId.slice(-8), turnRef: links[0].lastRef.slice(-8) } });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0]).not.toHaveProperty('prior', expect.anything());
    expect(dispatch.mock.calls[0][0]).toMatchObject({ desktopModelId });
    expect(dispatch.mock.calls[0][1]).toContain(done.position.sentenceText);
    expect(dispatch.mock.calls[0][1]).toContain(input.message);
    await app.close(); await boot();
    const ordinary = reply(), followup = await confirmed(row, projectCommand(row, { message: '第二个条件呢？', desktopModelId }));
    await worker.runNext();
    expect((await read(row, followup)).status).toBe('completed');
    expect(dispatch.mock.calls[1][0]).toMatchObject({ prior: links[0], desktopModelId });
    const saved = await call('get', base(row.id));
    expect(saved.messages.map((message: any) => message.modelId)).toEqual(Array(4).fill(projectModel));
    expect(JSON.stringify([saved, done, followup])).not.toContain(links[0].remoteId);
    await call('get', base(row.id), undefined, other, 403);
    await call('get', base(row.id) + '/turns', undefined, other, 403);
    await call('post', base(row.id) + '/narration/' + saved.messages[1].id, {}, parent, 403);
    await confirmed(second, projectCommand(second)); await worker.runNext();
    expect(dispatch.mock.calls[2][0]).not.toHaveProperty('prior', expect.anything());
    expect(ordinary).not.toHaveBeenCalled();
    await create(row); await worker.runNext();
    await call('post', base(row.id) + '/messages', { message: '普通提问', requestKey: randomUUID() });
    expect(ordinary.mock.calls[0][0]).toMatchObject({ history: [] });
    expect(ordinary.mock.calls[1][0]).toMatchObject({ history: [expect.anything(), expect.anything()] });
  });

  const secondLogin = () => call('post', '/auth/login', { principal: other.user.principal, credential: 'Turns-QA-only-20261025' }, null);
  it('stops queued project turns after logout and accepts only a freshly confirmed login without exposing it in exports', async () => {
    const row = await fixture(other), actor = await secondLogin(), { dispatch, links } = projectFixture(other);
    const first = await confirmed(row, projectCommand(row), 201, actor);
    await call('post', '/auth/logout', {}, actor);
    await worker.runNext();
    const failed = await read(row, first, other);
    expect(failed.status).toBe('failed');
    expect(dispatch).not.toHaveBeenCalled();
    const body = { generation: failed.task.generation, version: failed.task.version }, suffix = '/' + first.id + '/retry';
    await call('post', base(row.id) + '/turns' + suffix, body, other, 403);
    await confirmed(row, body, 201, other, suffix);
    await worker.runNext();
    const done = await read(row, first, other);
    expect(done.status).toBe('completed');
    expect(dispatch).toHaveBeenCalledTimes(1);
    const { accountRecords, portableRecords } = require('../../../dist/apps/api/src/modules/privacy/privacy-records.js');
    await store.requestContext(() => {
      const own = accountRecords(store, other.user.id, other.user.principal);
      const exported = portableRecords(own, other.user.id).classroomTurns.find((turn: any) => turn.id === first.id);
      const internal = store.find('classroomTurns', { id: first.id }).authorization.project;
      expect(exported.id).toBe(first.id);
      for (const value of [internal.loginId, internal.requestId, internal.version, links[0].remoteId])
        expect(JSON.stringify([done, exported])).not.toContain(value);
    });
  });

  it('fences the actual project POST after logout or cancellation during portal readiness checks', async () => {
    const { dispatch, grant } = projectFixture(other);
    for (const reason of ['logout', 'cancel']) {
      const row = await fixture(other), actor = await secondLogin();
      const turn = await confirmed(row, projectCommand(row), 201, actor);
      let blocked = false;
      dispatch.mockImplementationOnce(async (_request: unknown, _text: unknown, _auth: unknown, _signal: unknown, beforeSend: any) => {
        if (reason === 'logout') await call('post', '/auth/logout', {}, actor);
        else await control(row, await read(row, turn, other), 'cancel', other);
        try { await beforeSend(); } catch { blocked = true; }
        throw new grant.ConnectionError('assistant_portal_failed', 'stopped before dispatch');
      });
      await worker.runNext();
      expect(blocked).toBe(true);
      expect((await read(row, turn, other)).status).toBe(reason === 'logout' ? 'failed' : 'cancelled');
      expect((await call('get', base(row.id), undefined, other)).messages).toHaveLength(0);
    }
  });

  it('requires an administrator to retain their own binding for a linked project on create, replay, execution and retry', async () => {
    const row = await fixture(), { dispatch, grantSpy } = projectFixture();
    const admin = await call('post', '/auth/register', { principal: 'turns-admin@local.test', credential: 'Turns-QA-only-20261025' }, null);
    await store.transaction(() => { store.find('users', { id: admin.user.id }).role = 'admin'; });
    grantSpy.mockReturnValue(randomUUID());
    const profile = await call('post', '/students', { nickname: '本人监护授权', grade: 4, preferredSessionMinutes: 15, defaultVersionMap: { math: '', chinese: '', english: '' } }, admin);
    const studentId = profile.profile.id;
    await store.transaction(() => {
      Object.assign(store.find('classroomSessions', { id: row.id }), { studentId, ownerUserId: admin.user.id });
    });
    const input = projectCommand(row), turn = await confirmed(row, input, 201, admin);
    await store.transaction(() => { store.find('bindings', { studentId, parentUserId: admin.user.id }).status = 'revoked'; });
    await confirmed(row, input, 403, admin);
    await confirmed(row, projectCommand(row), 403, admin);
    await worker.runNext();
    const failed = await read(row, turn, admin);
    expect(failed.status).toBe('failed');
    await confirmed(row, { generation: failed.task.generation, version: failed.task.version }, 403, admin, '/' + turn.id + '/retry');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('sends only the adult question in a linked classroom, withholds results after revocation and rejects unsupported inputs', async () => {
    const row = await fixture(), { dispatch, grantSpy } = projectFixture(), ordinary = reply();
    const student = await call('post', '/students', { nickname: '关联课堂', grade: 4, preferredSessionMinutes: 15, defaultVersionMap: { math: '', chinese: '', english: '' } });
    await store.transaction(() => { store.find('classroomSessions', { id: row.id }).studentId = student.profile.id; });
    const questionId = row.lesson.questions[0].id, input = projectCommand(row, { questionId });
    await confirmed(row, input, 403, other);
    await confirmed(row, projectCommand(row, { intent: 'example' }), 400);
    await confirmed(row, projectCommand(row, { message: '问'.repeat(684) }), 400);
    await call('post', base(row.id) + '/messages', { message: input.message, requestKey: input.requestKey, modelId: projectModel }, parent, 400);
    grantSpy.mockReturnValueOnce(null);
    await confirmed(row, input, 403);
    const first = await confirmed(row, input); await worker.runNext();
    expect((await read(row, first)).status).toBe('completed');
    const outgoing = (dispatch.mock.calls[0][1] as string).split('\n');
    expect(outgoing.slice(2)).toEqual([input.message]);
    expect(outgoing[0]).toMatch(/^StudyAgent 课堂答疑 · /);
    expect(outgoing.join('')).not.toContain('当前一句：');
    for (const local of [student.profile.id, questionId, row.lesson.questions[0].prompt])
      expect(outgoing.join('\n')).not.toContain(local);
    expect((await call('get', base(row.id))).hintedQuestionIds).toContain(questionId);
    const answered = await call('post', base(row.id) + '/answers', { questionId, selectedIndex: 0, hintUsed: false, requestKey: randomUUID() });
    expect(answered.answers[0]).toMatchObject({ questionId, hintUsed: true });
    const next = await confirmed(row, projectCommand(row));
    dispatch.mockImplementationOnce(async () => {
      grantSpy.mockReturnValue(null);
      return { reply: '撤权后不能展示', portalLink: { conversationId: randomUUID(), remoteId: randomUUID(), lastRef: randomUUID() } };
    });
    await worker.runNext();
    expect((await read(row, next)).status).toBe('failed');
    expect((await call('get', base(row.id))).messages).toHaveLength(2);
    expect(ordinary).not.toHaveBeenCalled();
  });

  it('requires fresh confirmation for retries and never replays an uncertain project dispatch', async () => {
    const row = await fixture(), { dispatch, grant } = projectFixture(), ordinary = reply();
    const first = await confirmed(row, projectCommand(row));
    dispatch.mockRejectedValueOnce(new grant.ConnectionError('assistant_portal_failed', 'synthetic unavailable'));
    await worker.runNext();
    const failed = await read(row, first), suffix = '/' + first.id + '/retry';
    expect(failed.task.errorCode).toBe('classroom_project_unavailable');
    const body = { generation: failed.task.generation, version: failed.task.version };
    await call('post', base(row.id) + '/turns' + suffix, body, parent, 403);
    await confirmed(row, body, 201, parent, suffix);
    dispatch.mockRejectedValueOnce(new grant.ConnectionError('assistant_portal_uncertain', 'synthetic uncertain'));
    await worker.runNext();
    const uncertain = await read(row, first);
    expect(uncertain.task.errorCode).toBe('classroom_project_uncertain');
    await confirmed(row, { generation: uncertain.task.generation, version: uncertain.task.version }, 409, parent, suffix);
    expect(await worker.runNext()).toBe(false);
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(dispatch.mock.calls[1][0]).toEqual(dispatch.mock.calls[0][0]);
    expect(ordinary).not.toHaveBeenCalled();
  });

  it('does not authorize a new project dispatch through a generic task retry, even if the grant changes', async () => {
    const row = await fixture(), { dispatch, grantSpy } = projectFixture(), ordinary = reply();
    const turn = await confirmed(row, projectCommand(row));
    const cancelled = await control(row, turn, 'cancel');
    await store.transaction(async () => {
      const record = store.find('classroomTurns', { id: turn.id });
      await store.controlTask({ id: record.taskId, action: 'retry', expectedVersion: cancelled.task.version, actorId: parent.user.id });
    });
    grantSpy.mockReturnValue(null);
    await worker.runNext();
    const rejected = await read(row, turn);
    expect(rejected.task.generation).toBe(cancelled.task.generation + 1);
    expect(rejected.task.errorCode).toBe('classroom_project_uncertain');
    expect(dispatch).not.toHaveBeenCalled();
    expect(ordinary).not.toHaveBeenCalled();
  });

  // Keep the feedback scenarios on a separate real account so this suite respects per-user AI quotas.
  it('freezes an observed playback anchor, hides both keys, then restores assisted practice without changing the lesson', async()=>{
    const row=await fixture(other), path=base(row.id), endpoint=path+'/quick-checks';
    const playback={kind:'audio',elapsedMs:890,durationMs:3000};
    const input=command(row,{playback}),output=feedbackReply();
    vi.spyOn(chat,'reply').mockResolvedValue(output);
    await call('post',path+'/turns',command(row,{playback:{...playback,elapsedMs:9000}}),other,400);
    await call('post',path+'/turns',command(row,{playback:{kind:'boundary',charIndex:50000}}),other,400);
    const turn=await create(row,input,other);
    await call('post',path+'/turns',{...input,playback:{...playback,elapsedMs:999}},other,409);
    await worker.runNext();
    const saved=await call('get',path,undefined,other),message=saved.messages[1],first=message.quickCheck;
    expect(message.anchor).toMatchObject({page:0,cursor:0,unitId:input.unitId,stepId:input.stepId,playback});
    expect(first).toEqual({id:expect.any(String),prompt:output.quickCheck.prompt,options:output.quickCheck.options});
    expect(JSON.stringify(saved)).not.toContain(output.quickCheck.transfer.prompt);
    expect(JSON.stringify(saved)).not.toContain(output.quickCheck.explanation);
    for (const note of [...output.quickCheck.optionFeedback,...output.quickCheck.transfer.optionFeedback])
      expect(JSON.stringify(saved)).not.toContain(note);
    expect((await read(row,turn,other)).assistantMessageId).toBe(message.id);
    const answer={messageId:message.id,questionId:first.id,selectedIndex:0,requestKey:randomUUID()};
    await call('post',endpoint,answer,parent,403);
    await call('post',endpoint,{...answer,questionId:first.id+':transfer'},other,404);
    await call('post',path+'/answers',{questionId:first.id,selectedIndex:0,requestKey:randomUUID()},other,404);
    const wrong=await call('post',endpoint,answer,other);
    const receipt=wrong.messages[1].quickCheck.answer;
    expect(receipt).toMatchObject({selectedIndex:0,correct:false,correctIndex:1,explanation:output.quickCheck.explanation});
    expect(receipt.optionFeedback).toBe(output.quickCheck.optionFeedback[0]);
    for (const note of [...output.quickCheck.optionFeedback.slice(1),...output.quickCheck.transfer.optionFeedback])
      expect(JSON.stringify(wrong)).not.toContain(note);
    expect(receipt.transfer).toEqual({id:expect.any(String),prompt:output.quickCheck.transfer.prompt,options:output.quickCheck.transfer.options});
    expect((await call('post',endpoint,answer,other)).revision).toBe(wrong.revision);
    await call('post',endpoint,{...answer,selectedIndex:1},other,409);
    await call('post',endpoint,{...answer,selectedIndex:1,requestKey:randomUUID()},other,409);
    const follow=await create(row,command(row,{replyToMessageId:message.id,playback:{kind:'boundary',charIndex:0}}),other);
    expect(follow.replyToMessageId).toBe(message.id);
    await store.requestContext(()=>{
      const raw=store.find('classroomTurns',{id:follow.id});
      expect(JSON.parse(raw.context).priorReply.quickCheck).toMatchObject({selectedIndex:0,correct:false});
      expect(raw.context).not.toContain('correctIndex');
      expect(raw.context).not.toContain(output.quickCheck.transfer.prompt);
    });
    await control(row,follow,'cancel',other);
    await app.close();await boot();
    const restored=await call('get',path,undefined,other);
    expect(restored.messages[1].quickCheck.answer).toEqual(receipt);
    const moved=await call('post',endpoint,{...answer,questionId:receipt.transfer.id,requestKey:randomUUID()},other);
    expect(moved.messages[1].quickCheck.answer.transfer.answer).toMatchObject({correct:true,correctIndex:0});
    expect(moved.messages[1].quickCheck.answer.transfer.answer.optionFeedback).toBe(output.quickCheck.transfer.optionFeedback[0]);
    for (const note of output.quickCheck.transfer.optionFeedback.slice(1)) expect(JSON.stringify(moved)).not.toContain(note);
    expect(moved.answers).toEqual([]);
    expect(moved.hintReceipts).toEqual(saved.hintReceipts);
    expect(moved.lesson).toEqual(row.lesson);
    expect(moved.contentFingerprint).toBe(row.contentFingerprint);
    expect(moved.cursor).toBe(row.cursor);
  });
  it('keeps private scratch revisions off scoring and only sends an explicitly selected corrected transcript after answering',async()=>{
    const actor=await call('post','/auth/register',{principal:'scratch-'+randomUUID()+'@local.test',credential:'Turns-QA-only-20261025'},null);
    const row=await fixture(actor),path=base(row.id),endpoint=path+'/scratch';
    const question=row.lesson.questions.find((item:any)=>item.selectionMode!=='multiple'),questionId=question.id;
    const readPath=endpoint+'?questionId='+encodeURIComponent(questionId);
    const strokes=[{points:[{x:0.05,y:0.25},{x:0.4,y:0.6}]}],correctedText='1/2 + 1/4 = 2/6\n1/2 + 1/4 = 3/4';
    const draft={questionId,previousCount:0,requestKey:randomUUID(),strokes,recognitionText:'UNVERIFIED_LOCAL_ONLY',correctedText,review:false};
    await call('post',endpoint,draft,parent,403);
    await call('get',readPath,undefined,parent,403);
    await call('post',endpoint,{...draft,review:true},actor,409);
    await call('post',endpoint,{...draft,questionId:'missing'},actor,404);
    await call('post',endpoint,{...draft,strokes:[{points:[{x:1.5,y:0}]}]},actor,400);
    await call('post',endpoint,{...draft,strokes:Array(2).fill({points:Array(513).fill({x:0,y:1})})},actor,400);
    const first=await call('post',endpoint,draft,actor);
    expect(first.canReview).toBe(false);
    expect(first.versions[0]).toMatchObject({strokes,correctedText,recognitionText:draft.recognitionText,beforeAnswer:true});
    expect(first.versions[0].review).toBeUndefined();
    expect(await call('post',endpoint,draft,actor)).toEqual(first);
    await call('post',endpoint,{...draft,correctedText:'1=2'},actor,409);
    await call('post',endpoint,{...draft,requestKey:randomUUID()},actor,409);
    const message='请帮我核对这两步。\n'+correctedText;
    const input=command(row,{message,questionId,scratchVersionId:first.versions[0].id});
    await call('post',path+'/turns',input,actor,400);
    expect(await call('get',path,undefined,actor)).toEqual(row);
    const selectedIndex=(seed.answerKeys[questionId].answer+1)%question.options.length;
    const answered=await call('post',path+'/answers',{questionId,selectedIndex,requestKey:randomUUID()},actor);
    expect(answered.answers[0]).toMatchObject({correct:false,hintUsed:false});
    const reviewed=await call('post',endpoint,{...draft,requestKey:randomUUID(),previousCount:1,review:true},actor);
    expect(reviewed.versions[0]).toEqual(first.versions[0]);
    expect(reviewed.versions[1].review.map((line:any)=>line.status)).toEqual(['incorrect','correct']);
    expect(reviewed.versions[1].beforeAnswer).toBe(false);
    expect(await call('get',path,undefined,actor)).toEqual(answered);
    await call('post',path+'/turns',{...input,message:'未附上校对文字'},actor,400);
    await call('post',path+'/turns',{...input,scratchVersionId:'scratch:unknown'},actor,400);
    const sent={...input,scratchVersionId:reviewed.versions[1].id,practiceFocus:'reason'};
    const mock=vi.spyOn(chat,'reply').mockResolvedValue(feedbackReply());
    const turn=await create(row,sent,actor);
    expect(turn).toMatchObject({scratchVersionId:sent.scratchVersionId,scratchVersionNumber:2});
    await call('post',path+'/turns',{...sent,scratchVersionId:first.versions[0].id},actor,409);
    await worker.runNext();
    const payload=mock.mock.calls[0][0] as any;
    expect(payload.message).toBe(message);
    expect(JSON.stringify(payload)).not.toMatch(/UNVERIFIED_LOCAL_ONLY|scratchVersions|strokes|scratchVersionId/);
    await app.close();await boot();
    expect(await call('get',readPath,undefined,actor)).toEqual(reviewed);
    const restored=await call('get',path,undefined,actor);
    expect(restored.answers).toEqual(answered.answers);
    expect(restored.scratchVersions).toBeUndefined();
    expect(restored.messages).toHaveLength(2);
    for (const reply of restored.messages) expect(reply).toMatchObject({scratchVersionId:sent.scratchVersionId,scratchVersionNumber:2});
  });
  it('grounds error follow-up in a real first answer and excludes answer keys, explanations and hints',async()=>{
    const row=await fixture(other),path=base(row.id),question=row.lesson.questions.find((item:any)=>item.selectionMode!=='multiple');
    const questionId=question.id,selectedIndex=(seed.answerKeys[questionId].answer+1)%question.options.length;
    const input=command(row,{questionId,practiceFocus:'reason'});
    await call('post',path+'/turns',input,other,400);
    await call('post',path+'/turns',command(row,{replyToMessageId:'not-in-this-session'}),other,400);
    const first=await call('post',path+'/answers',{questionId,selectedIndex,requestKey:randomUUID()},other);
    expect(first.answers[0].correct).toBe(false);
    const turn=await create(row,input,other);
    const mock=vi.spyOn(chat,'reply').mockResolvedValue(feedbackReply());
    await worker.runNext();
    const request=mock.mock.calls[0][0] as any,context=JSON.parse(request.context);
    expect(request.classroomFeedback).toBe(true);
    expect(context).toMatchObject({practiceFocus:'reason',feedback:{selectedIndex,correct:false}});
    expect(request.context).not.toMatch(/correctIndices|optionExplanations|hintKeys|answerKeys/);
    expect(context.feedback).not.toHaveProperty('explanation');
    expect((await read(row,turn,other)).practiceFocus).toBe('reason');
    const after=await call('get',path,undefined,other);
    expect(after.answers).toEqual(first.answers);
    expect(after.messages[1]).toMatchObject({practiceFocus:'reason',questionId});
    expect(after.messages[1].anchor).not.toHaveProperty('playback');
  });
  it('commits one independent task and replays lost acknowledgments without repeated messages or board notes', async () => {
    const row = await fixture(), input = command(row), mock = reply(), turn = await create(row, input);
    expect(turn.status).toBe('queued'); expect(turn).not.toHaveProperty('authorization'); expect(turn).not.toHaveProperty('context');
    expect((await create(row, input)).id).toBe(turn.id); expect(mock).not.toHaveBeenCalled();
    await worker.runNext(); const done = await read(row, turn), saved = await call('get', base(row.id));
    expect(done.status).toBe('completed'); expect(done.position.sentenceText).toBe(row.presentation.tracks[input.stepId].units[0].text);
    expect(saved.messages).toHaveLength(2); expect(saved.messages[1].speech.version).toBe('speech-v2'); expect(saved.messages[1].board.page).toBe(0);
    expect((await create(row, input)).assistantMessageId).toBe(done.assistantMessageId); expect(await worker.runNext()).toBe(false); expect(mock).toHaveBeenCalledTimes(1);
    await call('post', base(row.id) + '/turns', { ...input, message: 'changed' }, parent, 409);
    await call('get', base(row.id) + '/turns', undefined, other, 403);
  });
  it('persists structured boards with frozen speech, keeps legacy notes and exports complete graphs after reopening', async () => {
    const row = await fixture(), turn = await create(row), mock = reply(); await worker.runNext();
    expect((mock.mock.calls[0][0] as any).classroomPresentation).toBe(true);
    const first = await call('get', base(row.id)), board = first.messages[1].board;
    expect(board.table.rows).toEqual([['12','3','4'],['12','4','3']]); expect(board.formulas[0].latex).toContain('frac');
    expect(board.reveal.sourceSha256).toBe(first.messages[1].speech.sourceSha256);
    expect(board.reveal.tableRowUnitIds).toEqual(first.messages[1].speech.units.slice(1,3).map((unit: any) => unit.id));
    await store.transaction(() => store.find('classroomSessions', {id:row.id}).messages.push({id:'legacy-note',role:'assistant',content:'旧说明',at:row.createdAt,board:{page:0,title:'旧笔记',points:['原要点']}}));
    await app.close(); await boot();
    const reopened = await call('get', base(row.id)); expect(reopened.messages[1].board).toEqual(board); expect(reopened.messages[2].board).toEqual({page:0,title:'旧笔记',points:['原要点']});
    expect((await read(row, turn)).assistantMessageId).toBe(first.messages[1].id); expect(await worker.runNext()).toBe(false);
    await store.requestContext(() => { const {portableRecords,accountRecords}=require('../../../dist/apps/api/src/modules/privacy/privacy-records.js');
      const exported=portableRecords(accountRecords(store,parent.user.id,parent.user.principal),parent.user.id).classroomSessions.find((value:any)=>value.id===row.id);
      expect(exported.messages[1].board).toEqual(board); expect(exported.messages[2].board.title).toBe('旧笔记');
    });
  });
  it('keeps the last successful receipt readable at the message limit and fixes legacy replay order', async () => {
    const row = await fixture(), input = command(row), mock = reply();
    await store.transaction(() => { const saved = store.find('classroomSessions', { id: row.id }); saved.messages = Array.from({ length: 98 }, (_, i) => ({ id: 'old-' + i, role: i % 2 ? 'assistant' : 'user', content: '保留的历史', at: row.createdAt })); });
    const turn = await create(row, input); await worker.runNext(); expect((await read(row, turn)).status).toBe('completed');
    expect((await create(row, input)).status).toBe('completed'); await call('post', base(row.id) + '/turns', command(row), parent, 400);
    const legacy = randomUUID(); await store.transaction(() => store.find('classroomSessions', { id: row.id }).requests.push({ key: legacy, hash: require('node:crypto').createHash('sha256').update(JSON.stringify(['旧回执', 'auto', null])).digest('hex'), kind: 'chat' }));
    expect((await call('post', base(row.id) + '/messages', { message: '旧回执', requestKey: legacy })).messages).toHaveLength(100); expect(mock).toHaveBeenCalledTimes(1);
  });
  it('rejects future/stale positions, same keys with changed mode/model and overlapping turns', async () => {
    const row = await fixture(); await call('post', base(row.id) + '/turns', command(row, { stepId: row.lesson.steps[1].id }), parent, 409);
    await call('post', base(row.id) + '/turns', command(row, { unitId: 'future-line' }), parent, 409);
    const input = command(row), turn = await create(row, input);
    await call('post', base(row.id) + '/turns', { ...input, intent: 'simplify' }, parent, 409);
    await call('post', base(row.id) + '/turns', { ...input, modelId: 'gpt-6-astra' }, parent, 409);
    await call('post', base(row.id) + '/turns', command(row), parent, 409);
    await call('post', base(row.id) + '/messages', { message: '旧入口', requestKey: randomUUID() }, parent, 409);
    expect((await control(row, turn, 'cancel')).status).toBe('cancelled');
  });
  it('saves practice help before generation and preserves it after cancellation without sending hints or future narration', async () => {
    const row = await fixture(), questionId = row.lesson.questions[0].id;
    await store.transaction(() => { store.find('classroomSessions', { id: row.id }).hintKeys[questionId] = ['PRIVATE_HINT_NEVER_SENT']; });
    const turn = await create(row, command(row, { questionId }));
    let saved = await call('get', base(row.id)); expect(saved.hintedQuestionIds).toContain(questionId);
    await store.requestContext(() => { const raw = store.find('classroomTurns', { id: turn.id }), context = JSON.parse(raw.context); expect(raw.context).not.toContain('PRIVATE_HINT_NEVER_SENT'); expect(context.practiceQuestion).not.toHaveProperty('hint'); expect(context.teaching).toHaveLength(1); expect(context.teaching[0].narration).toBe(turn.position.sentenceText); });
    await control(row, turn, 'cancel'); saved = await call('post', base(row.id) + '/answers', { questionId, selectedIndex: 0, requestKey: randomUUID() });
    expect(saved.answers[0].hintUsed).toBe(true); expect(saved.messages).toHaveLength(0);
  });
  it('cancels an in-flight response before publication and explicitly retries one new task generation', async () => {
    const row = await fixture(), input = command(row), turn = await create(row, input); let resolve!: (value: unknown) => void, arrived!: () => void;
    const arrival = new Promise<void>(done => { arrived = done; });
    vi.spyOn(chat, 'reply').mockImplementation(() => { arrived(); return new Promise(done => { resolve = done; }); });
    const running = worker.runNext(); await arrival; const latest = await read(row, turn); expect(latest.status).toBe('running');
    await control(row, latest, 'cancel'); resolve({ reply: '不应发布', modelName: 'Synthetic', modelId: input.modelId, evidenceIds: [] }); await running;
    const cancelled = await read(row, turn); expect(cancelled.status).toBe('cancelled'); expect((await call('get', base(row.id))).messages).toHaveLength(0);
    vi.restoreAllMocks(); const mock = reply(), retried = await control(row, cancelled, 'retry'); expect(retried.task.generation).toBe(2);
    await call('post', base(row.id) + '/turns/' + turn.id + '/cancel', { generation: 1, version: latest.task.version }, parent, 409);
    await worker.runNext(); expect((await read(row, turn)).status).toBe('completed'); expect(mock).toHaveBeenCalledTimes(1);
  });
  it('retains frozen teaching context while unrelated preferences and reading position change', async () => {
    const row = await fixture(), turn = await create(row), mock = reply();
    await store.transaction(() => { const saved = store.find('classroomSessions', { id: row.id }); saved.cursor = 1; saved.revealed = 2; saved.sentenceCursor = 0; saved.projectDraft = '新的无关草稿'; saved.revision++; });
    await worker.runNext(); expect((await read(row, turn)).position.cursor).toBe(0); const saved = await call('get', base(row.id));
    expect(saved.cursor).toBe(1); expect(saved.projectDraft).toBe('新的无关草稿'); expect(saved.messages[1].board.page).toBe(0); expect(mock).toHaveBeenCalledTimes(1);
  });
  it('does not publish when the frozen lesson or original guardian grant changes in flight', async () => {
    for (const change of ['lesson', 'grant']) {
      const row = await fixture();
      if (change === 'grant') { const student = await call('post', '/students', { nickname: '插问授权验证', grade: 4, preferredSessionMinutes: 15, defaultVersionMap: { math: '', chinese: '', english: '' } }); await store.transaction(() => { store.find('classroomSessions', { id: row.id }).studentId = student.profile.id; }); }
      const turn = await create(row); let resolve!: (value: unknown) => void, arrived!: () => void; const arrival = new Promise<void>(done => { arrived = done; });
      vi.spyOn(chat, 'reply').mockImplementation(() => { arrived(); return new Promise(done => { resolve = done; }); });
      const running = worker.runNext(); await arrival;
      await store.transaction(() => { const saved = store.find('classroomSessions', { id: row.id }); if (change === 'lesson') saved.lesson.objective += ' changed'; else store.find('bindings', { studentId: saved.studentId, parentUserId: parent.user.id }).status = 'revoked'; });
      resolve({ reply: '不能发布的旧回答', modelName: 'Synthetic', modelId: turn.modelId, evidenceIds: [] }); await running;
      await store.requestContext(() => { expect(store.find('classroomSessions', { id: row.id }).messages).toHaveLength(0); });
      vi.restoreAllMocks();
    }
  });
  it('supports all five intents and keeps actual model identity fixed in the queued command', async () => {
    for (const intent of ['question', 'example', 'simplify', 'prerequisite', 'compare']) {
      const row = await fixture(), mock = reply(), turn = await create(row, command(row, { intent, modelId: 'auto' }));
      expect(turn.modelId).not.toBe('auto'); await worker.runNext(); expect((await read(row, turn)).status).toBe('completed'); expect((mock.mock.calls[0][0] as any).modelId).toBe(turn.modelId);
      if (intent === 'prerequisite') expect((mock.mock.calls[0][0] as any).system).toContain('讲解建议'); vi.restoreAllMocks();
    }
  });
  it('recovers a queued turn after database reopen and exports no internal prompt or authorization', async () => {
    const row = await fixture(), turn = await create(row); await app.close(); await boot(); const mock = reply();
    expect((await read(row, turn)).status).toBe('queued'); await worker.runNext(); expect((await read(row, turn)).status).toBe('completed'); expect(mock).toHaveBeenCalledTimes(1);
    await store.requestContext(() => { const { portableRecords, accountRecords } = require('../../../dist/apps/api/src/modules/privacy/privacy-records.js');
      const portable = portableRecords(accountRecords(store, parent.user.id, parent.user.principal), parent.user.id).classroomTurns.find((value: any) => value.id === turn.id);
      expect(portable).toBeDefined(); for (const field of ['authorization','context','history','inputHash','lessonHash','taskId']) expect(portable).not.toHaveProperty(field);
    });
  });
  it('does not publish or invoke a model when privacy deletion removed the queued business record', async () => {
    const row = await fixture(), turn = await create(row), mock = reply();
    await store.transaction(() => { const { accountRecords } = require('../../../dist/apps/api/src/modules/privacy/privacy-records.js'); expect(accountRecords(store, parent.user.id, parent.user.principal).classroomTurns.some((value: any) => value.id === turn.id)).toBe(true); store.remove('classroomTurns', { id: turn.id }); });
    await worker.runNext(); expect(mock).not.toHaveBeenCalled(); expect((await call('get', base(row.id))).messages).toHaveLength(0);
  });
  it('serializes simultaneous same-key submissions and replays the winner', async () => {
    const row = await fixture(), input = command(row), mock = reply();
    const results = await Promise.all([1, 2].map(() => request(app.getHttpServer()).post('/api' + base(row.id) + '/turns').set('Authorization', 'Bearer ' + parent.token).send(input)));
    expect(results.every(result => [201, 409].includes(result.status))).toBe(true); expect(results.some(result => result.status === 201)).toBe(true);
    const turn = await create(row, input); expect(await call('get', base(row.id) + '/turns')).toHaveLength(1);
    await worker.runNext(); expect((await read(row, turn)).status).toBe('completed'); expect(mock).toHaveBeenCalledTimes(1);
  });
  it('uses the actual learner allowlist and rejects results after its original access version changes', async () => {
    const row = await fixture(), studentId = (await call('post', '/students', { nickname: '学生插问验证', grade: 4, preferredSessionMinutes: 15, defaultVersionMap: { math: '', chinese: '', english: '' } })).profile.id;
    const access = await call('post', `/students/${studentId}/learning-access`, { enabled: true, expectedVersion: 0, requestKey: randomUUID(), reason: '验证持久课堂插问' });
    const code = await call('post', `/students/${studentId}/learning-access/codes`, { expectedVersion: access.version, requestKey: randomUUID() });
    const learner = await call('post', '/auth/learning-code', { code: code.code }, null);
    await store.transaction(() => { const saved = store.find('classroomSessions', { id: row.id }); saved.studentId = studentId; saved.ownerUserId = learner.user.id;const courseId='qa-allowlist-course-'+randomUUID();store.append('studioCourses',{id:courseId,studentId,subject:'math',grade:4,term:'upper',title:'合成授权入口课程',description:'仅核对字幕/插问授权，原课堂为合成快照，不创建正式知识映射。',objective:'核对学习码实际授权和撤回。',status:'active',source:'studyagent_curriculum',scopeVersion:1,textbookVersion:'synthetic-allowlist-only',focusAtomIds:[],units:[],materials:[],fingerprint:saved.contentFingerprint,createdAt:saved.createdAt,updatedAt:saved.updatedAt});saved.studioCourseId=courseId;saved.courseId=courseId; });
    const { dispatch, grantSpy } = projectFixture();
    grantSpy.mockReturnValue(randomUUID());
    await confirmed(row, projectCommand(row), 403, learner);
    expect(dispatch).not.toHaveBeenCalled();
    const guardian = await fixture();
    await store.transaction(() => { store.find('classroomSessions', { id: guardian.id }).studentId = studentId; });
    const privateTurn = await confirmed(guardian, projectCommand(guardian));
    await worker.runNext();
    expect((await read(guardian, privateTurn)).status).toBe('completed');
    await call('get', base(guardian.id), undefined, learner, 403);
    await call('get', base(guardian.id) + '/turns', undefined, learner, 403);
    await call('get', base(guardian.id) + '/turns/' + privateTurn.id, undefined, learner, 403);
    const practiceId=await store.transaction(()=>{
      const copy=structuredClone(store.find('classroomSessions',{id:row.id}));
      copy.id='classroom_'+randomUUID();
      store.append('classroomSessions',copy);
      return copy.id;
    });
    const practice=await call('get',base(practiceId),undefined,learner);
    const scratchPath=base(practiceId)+'/scratch',scratchQuestion=practice.lesson.questions[0].id;
    const scratchBody={questionId:scratchQuestion,requestKey:randomUUID(),previousCount:0,review:false,recognitionText:'',correctedText:'1+1=2',strokes:[]};
    const scratchQuery='?questionId='+encodeURIComponent(scratchQuestion);
    const savedScratch=await call('post',scratchPath,scratchBody,learner);
    expect(await call('get',scratchPath+scratchQuery,undefined,learner)).toEqual(savedScratch);
    await store.requestContext(()=>{
      const {studentRecords,portableRecords}=require('../../../dist/apps/api/src/modules/privacy/privacy-records.js');
      const records=studentRecords(store,studentId);
      const exported=(userId:string)=>portableRecords(records,userId).classroomSessions.find((session:any)=>session.id===practiceId);
      expect(exported(learner.user.id).scratchVersions[0].versions).toEqual(savedScratch.versions);
      expect(exported(parent.user.id)?.scratchVersions).toBeUndefined();
    });
    await call('get',scratchPath+scratchQuery,undefined,parent,403);
    await call('post',base(guardian.id)+'/scratch',scratchBody,learner,403);
    await call('post',scratchPath,{...scratchBody,requestKey:randomUUID(),previousCount:1,review:true},learner,409);
    const local=vi.spyOn(chat,'reply').mockResolvedValueOnce(feedbackReply());
    await create(practice,command(practice),learner);
    await worker.runNext();
    local.mockRestore();
    const message=(await call('get',base(practiceId),undefined,learner)).messages[1];
    const endpoint=base(practiceId)+'/quick-checks';
    const attempt={messageId:message.id,questionId:message.quickCheck.id,requestKey:randomUUID(),selectedIndex:1};
    await call('post',endpoint,attempt,parent,403);
    await call('post',base(guardian.id)+'/quick-checks',attempt,learner,403);
    const receipt=await call('post',endpoint,attempt,learner);
    expect(receipt.messages[1].quickCheck.answer.correct).toBe(true);
    expect(receipt.messages[1].quickCheck.answer.transfer).toBeUndefined();
    expect(receipt.answers).toHaveLength(0);
    const turn = await create(row, command(row), learner); expect((await read(row, turn, learner)).status).toBe('queued');
    await call('get', base(row.id) + '/turns', undefined, parent, 403);
    await store.transaction(() => { store.find('studentLearningAccess', { studentId }).version++; }); const mock = reply();
    await call('post',endpoint,attempt,learner,401);
    await call('post',scratchPath,scratchBody,learner,401);
    await call('get',scratchPath+scratchQuery,undefined,learner,401);
    await worker.runNext(); expect(mock).not.toHaveBeenCalled();
    await store.requestContext(async () => { expect(store.find('classroomSessions', { id: row.id }).messages).toHaveLength(0); expect((await store.tasks.get(store.find('classroomTurns', { id: turn.id }).taskId)).state).toBe('failed'); });
  });
  it('retains provider failure until an explicit retry and never silently changes model', async () => {
    const row = await fixture(), turn = await create(row), mock = vi.spyOn(chat, 'reply').mockRejectedValue(new Error('Synthetic provider unavailable'));
    await worker.runNext(); const failed = await read(row, turn); expect(failed.status).toBe('failed'); expect(await worker.runNext()).toBe(false);
    mock.mockResolvedValue({ reply: '服务恢复后的说明。', modelName: 'Synthetic', modelId: turn.modelId, evidenceIds: [] });
    await control(row, failed, 'retry'); await worker.runNext(); expect((await read(row, turn)).status).toBe('completed'); expect(mock).toHaveBeenCalledTimes(2);
    expect(mock.mock.calls.every(([input]: any) => input.modelId === turn.modelId)).toBe(true);
  });
  it('removes turns through actual child privacy deletion and prevents queued model calls', async () => {
    const row = await fixture(), studentId = (await call('post', '/students', { nickname: '隐私删除插问验证', grade: 4, preferredSessionMinutes: 15, defaultVersionMap: { math: '', chinese: '', english: '' } })).profile.id;
    await store.transaction(() => { store.find('classroomSessions', { id: row.id }).studentId = studentId; });
    const turn = await create(row), mock = reply(), preview = await call('get', `/privacy/students/${studentId}/deletion-preview`);
    await call('post', `/privacy/students/${studentId}/delete`, { credential: 'Turns-QA-only-20261025', confirmation: preview.confirmation, fingerprint: preview.fingerprint, requestKey: randomUUID() });
    await worker.runNext(); expect(mock).not.toHaveBeenCalled(); await store.requestContext(() => { expect(store.find('classroomTurns', { id: turn.id })).toBeUndefined(); });
  });
  it('shows the worker stage while answering and withholds a reply that would be unsafe for a minor profile', async () => {
    const updates = vi.spyOn(store.tasks,'heartbeat');
    const row = await fixture(); let seen: string | undefined, release = () => {};
    const gate = new Promise<void>(done => { release = done; });
    vi.spyOn(chat, 'reply').mockImplementation(async () => { await gate; return structuredReply(); });
    const turn = await create(row), running = worker.runNext();
    await expect.poll(async () => { seen = (await read(row, turn)).stage; return seen; }, { timeout: 10000 }).toBe('explaining');
    release(); await running; const done = await read(row, turn);
    expect(done.status).toBe('completed'); expect(done).not.toHaveProperty('stage');
    const stages=updates.mock.calls.map((args:any)=>args[2]?.stage).filter(Boolean);
    expect(stages).toEqual(['explaining','checking','saving']);
    // Minor profile: the same contact request passes for an adult session and is withheld for a child one.
    vi.restoreAllMocks();
    const contact = { ...structuredReply(), reply: '把你的微信号发给我，我们单独聊这道题。' };
    vi.spyOn(chat, 'reply').mockResolvedValue(contact);
    const adult = await fixture(), adultTurn = await create(adult); await worker.runNext();
    expect((await read(adult, adultTurn)).status).toBe('completed');
    // A real child profile created by this parent; the session and turn both belong to it.
    const created = await call('post', '/students', { nickname: '合成未成年', grade: 4, preferredSessionMinutes: 15, defaultVersionMap: { chinese: '', math: '', english: '' } });
    const childId = created.profile.id, child = await fixture();
    await store.transaction(() => { store.find('classroomSessions', { id: child.id }).studentId = childId; });
    const childTurn = await create(child);
    await worker.runNext(); const withheld = await read(child, childTurn);
    // The internal reason stays in the server log; learners see the generic retryable failure.
    expect(withheld.status).toBe('failed'); expect(withheld.task.errorCode).toBe('classroom_turn_failed');
    const unsafe=feedbackReply();
    unsafe.quickCheck.transfer.optionFeedback[1]=contact.reply;
    vi.mocked(chat.reply).mockResolvedValueOnce(unsafe);
    const unsafeTurn=await create(child);
    await worker.runNext();
    expect((await read(child,unsafeTurn)).status).toBe('failed');
    expect((await call('get',base(child.id))).messages).toHaveLength(0);
    await store.requestContext(() => expect(store.find('classroomSessions', { id: child.id }).messages.some((message: any) => message.content.includes('微信号'))).toBe(false));
  });
  it('shows the guarded reply while it is written and never keeps the draft after the turn ends', async () => {
    // 232 §5 step two: partial model output reaches the turn view through the output guard; nothing is stored.
    const row = await fixture(), text = '先看叶绿体吸收的光，再看它怎样变成储存在糖里的化学能。'.repeat(3);
    let release = () => {}; const gate = new Promise<void>(done => { release = done; });
    vi.spyOn(chat, 'reply').mockImplementation(async (input: any) => { input.onText('{"reply":"' + text); await gate; return structuredReply(); });
    const turn = await create(row), running = worker.runNext();
    await expect.poll(async () => (await read(row, turn)).draft, { timeout: 10000 }).toBe(text.slice(0, text.length - 40));
    release(); await running; const done = await read(row, turn);
    expect(done.status).toBe('completed'); expect(done).not.toHaveProperty('draft');
    await store.requestContext(() => expect(store.find('classroomSessions', { id: row.id }).messages.some((message: any) => message.content.includes('叶绿体吸收'))).toBe(false));
    // A minor's draft stops at the first partial reply the guard rejects, before the rejected phrase is ever shown.
    vi.restoreAllMocks(); let releaseChild = () => {}, called = () => {}; const childGate = new Promise<void>(done => { releaseChild = done; }), childCalled = new Promise<void>(done => { called = done; });
    vi.spyOn(chat, 'reply').mockImplementation(async (input: any) => { input.onText('{"reply":"' + text); input.onText('{"reply":"' + text + '把你的微信号发给我'); called(); await childGate; return structuredReply(); });
    const created = await call('post', '/students', { nickname: '合成流式未成年', grade: 5, preferredSessionMinutes: 15, defaultVersionMap: { chinese: '', math: '', english: '' } });
    const child = await fixture(); await store.transaction(() => { store.find('classroomSessions', { id: child.id }).studentId = created.profile.id; });
    const childTurn = await create(child), childRunning = worker.runNext();
    await childCalled; const live = await read(child, childTurn); expect(live.status).toBe('running'); expect(live).not.toHaveProperty('draft');
    releaseChild(); await childRunning; expect((await read(child, childTurn)).status).toBe('completed');
  });
  it('hides an adult draft and rechecks before publishing if a guardian tightens the profile in flight', async () => {
    const created = await call('post', '/students', { nickname: '合成切换', grade: 4, preferredSessionMinutes: 15,
      defaultVersionMap: { chinese: '', math: '', english: '' } });
    const child = await fixture(), studentId = created.profile.id, settings = '/students/' + studentId + '/settings';
    await call('post', settings, { minor: false });
    await store.transaction(() => { store.find('classroomSessions', { id: child.id }).studentId = studentId; });
    const reply = '加我微💬信。' + '先观察不同时间段里记录的结果。'.repeat(5);
    let release = () => {};
    const gate = new Promise<void>(done => { release = done; });
    vi.spyOn(chat, 'reply').mockImplementation(async (input: any) => {
      input.onText('{"reply":"' + reply); await gate; return { ...structuredReply(), reply };
    });
    const turn = await create(child), running = worker.runNext();
    try {
      await expect.poll(async () => (await read(child, turn)).draft, { timeout: 10000 }).toContain('加我');
      await call('post', settings, { minor: true });
      expect(await read(child, turn)).not.toHaveProperty('draft');
    } finally { release(); await running; }
    expect((await read(child, turn)).status).toBe('failed');
    await store.requestContext(() => expect(store.find('classroomSessions', { id: child.id }).messages
      .some((item: any) => item.content === reply)).toBe(false));
  });
  it('recovers an expired worker lease after restart and fences the previous worker output', async () => {
    const row = await fixture(), turn = await create(row), old = await store.tasks.claim(['classroom.turn.reply'], 1);
    expect(old).not.toBeNull(); await app.close(); await boot(); const mock = reply(); await worker.runNext();
    expect((await read(row, turn)).status).toBe('completed'); expect(mock).toHaveBeenCalledTimes(1);
    await expect(store.transaction(() => { store.find('classroomSessions', { id: row.id }).projectDraft = 'STALE_WORKER_OUTPUT'; }, { id: old.id, token: old.leaseToken })).rejects.toThrow();
    expect((await call('get', base(row.id))).projectDraft).not.toBe('STALE_WORKER_OUTPUT');
  });
  it.skipIf(Boolean(process.env.STUDY_TEST_CLASSROOM_TURN_POSTGRES_URL))('retains turn context through a real SQLite backup and cold restore with invalid old leases', async () => {
    const completed = await fixture(); reply(); await create(completed); await worker.runNext(); vi.restoreAllMocks();
    const savedBoard = (await call('get', base(completed.id))).messages[1].board;
    const row = await fixture(), turn = await create(row), old = await store.tasks.claim(['classroom.turn.reply'], 1);
    const recovery = mkdtempSync(join(tmpdir(), 'study-turn-backup-'));
    try {
      const backup = require('../../../../../scripts/operations/backup.cjs');
      await backup.createBundle({ dataDir: directory, destination: join(recovery, 'bundle') });
      expect((await backup.verifyBundle({ bundle: join(recovery, 'bundle') })).verifiedFiles).toBe(1);
      await app.close(); await backup.restoreBundle({ bundle: join(recovery, 'bundle'), destination: join(recovery, 'restored') });
      process.env.STUDY_DATA_DIR = join(recovery, 'restored'); await boot();
      const logged = await call('post', '/auth/login', { principal: parent.user.principal, credential: 'Turns-QA-only-20261025' }, null);
      const previousParent = parent; parent = logged; const mock = reply();
      try {
        expect((await call('get', base(completed.id))).messages[1].board).toEqual(savedBoard);
        const restored = await read(row, turn); expect(restored.task.generation).toBeGreaterThan(1);
        await worker.runNext(); expect((await read(row, turn)).status).toBe('completed'); expect(mock).toHaveBeenCalledTimes(1);
        await expect(store.transaction(() => {}, { id: old.id, token: old.leaseToken })).rejects.toThrow();
      } finally { parent = previousParent; }
      await app.close(); process.env.STUDY_DATA_DIR = directory; await boot();
      // Finish the original source copy independently; restored output cannot update it.
      const sourceMock = reply(); await worker.runNext(); expect((await read(row, turn)).status).toBe('completed'); expect(sourceMock).toHaveBeenCalled();
    } finally { rmSync(recovery, { recursive: true, force: true }); }
  });
});
