import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classroomCourse, classroomLesson } from './classroom-curriculum';
import { classroomSentences } from '@study-agent/contracts';
import { conceptNotes } from './classroom-board-notes';

describe('classroom teaching sessions and persistent isolation', () => {
  const directory = mkdtempSync(join(tmpdir(), 'study-classroom-'));
  const names = ['NODE_ENV', 'STUDY_STORAGE', 'STUDY_DATA_DIR', 'STUDY_WORKER_ENABLED', 'STUDY_SEED_FOUNDATION',
    'OPENAI_API_KEY', 'MINIMAX_API_KEY', 'XIAOJIU_CHAT_ENABLED'] as const;
  const prior = Object.fromEntries(names.map(name => [name, process.env[name]]));
  let app: any, parent: any, other: any;
  async function boot() {
    const { AppModule } = require('../../../dist/apps/api/src/app.module.js');
    app = await NestFactory.create(AppModule, { logger: false }); app.setGlobalPrefix('api'); await app.init();
  }
  beforeAll(async () => {
    Object.assign(process.env, { NODE_ENV: 'development', STUDY_STORAGE: 'sqlite', STUDY_DATA_DIR: directory,
      STUDY_WORKER_ENABLED: 'false', STUDY_SEED_FOUNDATION: 'false', XIAOJIU_CHAT_ENABLED: 'false' });
    delete process.env.OPENAI_API_KEY; delete process.env.MINIMAX_API_KEY;
    await boot();
    parent = (await request(app.getHttpServer()).post('/api/auth/register').send({ principal: 'classroom@test', credential: 'classroom-test-only' }).expect(201)).body.data;
    other = (await request(app.getHttpServer()).post('/api/auth/register').send({ principal: 'classroom-other@test', credential: 'classroom-test-only' }).expect(201)).body.data;
  });
  afterAll(async () => {
    await app?.close();
    for (const [name, value] of Object.entries(prior)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    rmSync(directory, { recursive: true, force: true });
  });
  async function call(method: 'get' | 'post' | 'patch', path: string, body?: unknown, actor = parent,
    status = method === 'post' ? 201 : 200) {
    if(method==='patch'&&/^\/learning\/classroom\/sessions\/[^/]+$/.test(path)&&body&&typeof body==='object'){
      const response=await request(app.getHttpServer()).get('/api'+path).set('Authorization','Bearer '+actor.token),saved=response.body.data,command=body as any;
      if(response.status===200&&saved.presentation&&command.presentationVersion===undefined){const step=saved.lesson.steps[command.cursor??saved.cursor],index=command.sentenceCursor??((command.cursor??saved.cursor)===saved.cursor?saved.sentenceCursor??0:0);body={...command,presentationVersion:saved.presentation.version,unitId:saved.presentation.tracks[step?.id]?.units[index]?.id};}
    }
    let query = request(app.getHttpServer())[method]('/api' + path).set('Authorization', 'Bearer ' + actor.token);
    if (body !== undefined) query = query.send(body as object);
    return (await query.expect(status)).body.data;
  }
  const base = '/learning/classroom';

  it('provides 60 unique micro-lessons and five unit checks with complete private answer keys', async () => {
    const catalog = await call('get', base + '/catalog');
    expect(catalog.course.units).toHaveLength(5);
    const ids = catalog.course.units.flatMap((unit: any) => unit.lectures.flatMap((lecture: any) => lecture.lessons.map((lesson: any) => lesson.id)));
    expect(new Set(ids).size).toBe(60);
    for (const id of ids) {
      const lesson = classroomLesson(id)!;
      expect(lesson.steps.length).toBeGreaterThanOrEqual(6);
      expect(new Set(lesson.steps.map(step => step.id)).size).toBe(lesson.steps.length);
      expect(lesson.questions[0].options).toHaveLength(4);
      expect(conceptNotes[lesson.title]?.length).toBeGreaterThanOrEqual(2);
      for (const step of lesson.steps) {
        expect(step.blocks.some(block => block.kind === 'text' && block.text === step.narration)).toBe(false);
        expect(classroomSentences(step.narration).join('').replace(/\s/g, '')).toBe(step.narration.replace(/\s/g, ''));
      }
    }
    for (const unit of classroomCourse().units) expect(classroomLesson('unit-exam:' + unit.id)?.questions).toHaveLength(12);
    expect(classroomLesson('soc-1-1-1')?.questions).toHaveLength(6);
    const session = await call('post', base + '/sessions', { lessonId: 'soc-1-1-1' });
    const replay = await call('post', base + '/sessions', { lessonId: 'soc-1-1-1' });
    expect(replay.id).toBe(session.id);
    expect(session).not.toHaveProperty('answerKeys'); expect(session).not.toHaveProperty('requests');
    expect(session.lesson.questions[0]).not.toHaveProperty('answer');
    await call('get', base + '/sessions/' + session.id, undefined, other, 403);
    await call('patch', base + '/sessions/' + session.id, { expectedRevision: 0, cursor: 1, revealed: 2 }, other, 403);
    await call('post', base + '/sessions/' + session.id + '/narration/' + encodeURIComponent(session.lesson.steps[0].id), {}, other, 403);
  });

  it('keeps first answers, hint flags and skip receipts immutable without creating mastery evidence', async () => {
    const session = await call('post', base + '/sessions', { lessonId: 'soc-1-1-2' });
    const questionId = session.lesson.questions[0].id, requestKey = randomUUID();
    const command = { questionId, selectedIndex: 0, hintUsed: true, requestKey };
    const first = await call('post', base + '/sessions/' + session.id + '/answers', command);
    expect(first.answers).toHaveLength(1); expect(first.answers[0].hintUsed).toBe(true);
    const replay = await call('post', base + '/sessions/' + session.id + '/answers', command);
    expect(replay.answers).toEqual(first.answers);
    await call('post', base + '/sessions/' + session.id + '/answers', { ...command, selectedIndex: 1 }, parent, 409);
    const altered = await call('post', base + '/sessions/' + session.id + '/answers', { questionId, selectedIndex: 1, requestKey: randomUUID() });
    expect(altered.answers).toEqual(first.answers);
    const path=base+'/sessions/'+session.id+'/corrections';
    const retry={questionId,requestKey:randomUUID(),selectedIndices:first.answers[0].correctIndices,previousCount:0};
    await call('post',path,retry,other,403);
    await call('post',path,{...retry,questionId:session.lesson.questions[1].id},parent,409);
    await call('post',path,{...retry,selectedIndices:[20]},parent,400);
    const correction=await call('post',path,retry);
    expect(correction.corrections).toMatchObject([{questionId,correct:true}]);
    expect(correction.answers).toEqual(first.answers);
    expect((await call('post',path,retry)).corrections).toEqual(correction.corrections);
    await call('post',path,{...retry,previousCount:1},parent,409);
    await call('post',path,{...retry,requestKey:randomUUID()},parent,409);
    await call('post', base + '/sessions/' + session.id + '/messages', { message: '请提示如何比较两个解释', modelId: 'auto', requestKey: randomUUID() }, parent, 503);
    const { InMemoryStoreService } = require('../../../dist/apps/api/src/infrastructure/in-memory-store.service.js');
    const store = app.get(InMemoryStoreService);
    await store.requestContext(() => { expect(store.inspect('diagnosticResponses')).toHaveLength(0); expect(store.inspect('diagnosticPlans')).toHaveLength(0); });
  });

  it('saves hints before submission and preserves assistance after refresh and restart', async () => {
    const session = await call('post', base + '/sessions', { lessonId: 'soc-2-2-3' });
    const questionId = session.lesson.questions[0].id, requestKey = randomUUID();
    await call('post', base + '/sessions/' + session.id + '/hints', { questionId, requestKey }, other, 403);
    const hinted = await call('post', base + '/sessions/' + session.id + '/hints', { questionId, requestKey });
    expect(hinted.hintedQuestionIds).toContain(questionId); expect(hinted.answers).toEqual([]);
    expect((await call('post', base + '/sessions/' + session.id + '/hints', { questionId, requestKey })).revision).toBe(hinted.revision);
    await call('post', base + '/sessions/' + session.id + '/hints', { questionId: 'foreign-question', requestKey }, parent, 409);
    await app.close(); await boot();
    expect((await call('get', base + '/sessions/' + session.id)).hintedQuestionIds).toContain(questionId);
    const submitted = await call('post', base + '/sessions/' + session.id + '/answers', { questionId, selectedIndex: 0, hintUsed: false, requestKey: randomUUID() });
    expect(submitted.answers[0].hintUsed).toBe(true);
    await call('post', base + '/sessions/' + session.id + '/hints', { questionId, requestKey: randomUUID() }, parent, 400);
  });

  it('grants sequential frozen hints once and keeps dont-know separate from skip and wrong', async () => {
    const session = await call('post', base + '/sessions', { lessonId: 'soc-5-2-1' });
    const question = session.lesson.questions[1], questionId = question.id;
    const { classroomHintKeys } = require('../../../dist/apps/api/src/modules/learning/classroom-curriculum.js');
    const privateHints = classroomHintKeys(questionId);
    expect(session).not.toHaveProperty('hintKeys'); expect(question.hint).toBe(''); expect(question.hintCount).toBe(2);
    expect(JSON.stringify(session)).not.toContain(privateHints[0]); expect(JSON.stringify(session)).not.toContain(privateHints[1]);
    await call('post', base + '/sessions/' + session.id + '/hints', { questionId, level: 2, requestKey: randomUUID() }, parent, 409);
    const key = randomUUID(), command = { questionId, level: 1, requestKey: key };
    const first = await call('post', base + '/sessions/' + session.id + '/hints', command);
    expect(first.hintReceipts).toHaveLength(1); expect(first.hintReceipts[0].text).toBe(privateHints[0]);
    expect(JSON.stringify(first)).not.toContain(privateHints[1]);
    expect((await call('post', base + '/sessions/' + session.id + '/hints', command)).revision).toBe(first.revision);
    expect((await call('post', base + '/sessions/' + session.id + '/hints', { ...command, requestKey: randomUUID() })).hintReceipts).toHaveLength(1);
    expect((await call('post', base + '/sessions/' + session.id + '/hints', { questionId, requestKey: randomUUID() })).hintReceipts).toHaveLength(1);
    await call('post', base + '/sessions/' + session.id + '/hints', { ...command, level: 2 }, parent, 409);
    await app.close(); await boot();
    expect((await call('get', base + '/sessions/' + session.id)).hintReceipts).toEqual(first.hintReceipts);
    const second = await call('post', base + '/sessions/' + session.id + '/hints', { questionId, level: 2, requestKey: randomUUID() });
    expect(second.hintReceipts.map((hint: any) => hint.text)).toEqual(privateHints);
    const answer = { questionId, selectedIndex: null, disposition: 'dont_know', hintUsed: false, requestKey: randomUUID() };
    const submitted = await call('post', base + '/sessions/' + session.id + '/answers', answer);
    expect(submitted.answers[0]).toMatchObject({ disposition: 'dont_know', selectedIndex: null, correct: false, hintUsed: true, hintLevel: 2 });
    expect((await call('post', base + '/sessions/' + session.id + '/answers', answer)).answers).toEqual(submitted.answers);
    await call('post', base + '/sessions/' + session.id + '/answers', { ...answer, selectedIndex: 0 }, parent, 400);
    await call('post', base + '/sessions/' + session.id + '/answers', { ...answer, disposition: 'answered', requestKey: randomUUID() }, parent, 400);
    const skipped = await call('post', base + '/sessions/' + session.id + '/answers', { questionId: session.lesson.questions[2].id, selectedIndex: null, requestKey: randomUUID() });
    expect(skipped.answers[1].disposition).toBe('skip');
    await app.close(); await boot();
    expect((await call('get', base + '/sessions/' + session.id)).answers).toEqual(skipped.answers);
  });

  it('retains identical teaching progress while old practice and legacy hints remain frozen', async () => {
    const saved = await call('post', base + '/sessions', { lessonId: 'soc-2-3-4' });
    const { InMemoryStoreService } = require('../../../dist/apps/api/src/infrastructure/in-memory-store.service.js');
    const store = app.get(InMemoryStoreService);
    await store.transaction(() => {
      const row = store.find('classroomSessions', { id: saved.id }); row.contentFingerprint = 'legacy-practice';
      row.lesson.questions = row.lesson.questions.slice(0, 1); row.lesson.questions[0].hint = '旧版原始提示，只按原快照提供。';
      delete row.lesson.practiceVersion; delete row.hintKeys; delete row.hintReceipts;
      delete row.presentation;
      row.status = 'completed'; row.cursor = row.lesson.steps.length - 1; row.revealed = row.lesson.steps.length;
    });
    const current = await call('post', base + '/sessions', { lessonId: saved.lessonId, useCurrentVersion: true });
    expect(current.lesson.questions).toHaveLength(3); expect(current.answers).toEqual([]);
    const catalog = await call('get', base + '/catalog');
    expect(catalog.readingProgress).toContainEqual(expect.objectContaining({ lessonId: saved.lessonId, sessionId: saved.id, completed: true }));
    expect(catalog.progress).toContainEqual(expect.objectContaining({ sessionId: current.id, answered: 0, completed: false }));
    expect(catalog.archivedSessions).toContainEqual(expect.objectContaining({ sessionId: saved.id, total: 1 }));
    const old = await call('get', base + '/sessions/' + saved.id); expect(old.lesson.questions[0]).toMatchObject({ hint: '', hintCount: 1 });
    await call('post', base + '/sessions/' + saved.id + '/hints', { questionId: old.lesson.questions[0].id, level: 2, requestKey: randomUUID() }, parent, 400);
    const hint = await call('post', base + '/sessions/' + saved.id + '/hints', { questionId: old.lesson.questions[0].id, level: 1, requestKey: randomUUID() });
    expect(hint.hintReceipts[0].text).toBe('旧版原始提示，只按原快照提供。');
    await store.transaction(() => { store.find('classroomSessions', { id: saved.id }).lesson.steps[0].narration += '原讲解已不同'; });
    expect((await call('get', base + '/catalog')).readingProgress).not.toContainEqual(expect.objectContaining({ sessionId: saved.id }));
    await app.close(); await boot();
    expect((await call('get', base + '/sessions/' + saved.id)).hintReceipts).toEqual(hint.hintReceipts);
  });

  it('keeps old unit questions and scoring readable after a new check is published', async () => {
    const saved = await call('post', base + '/sessions', { lessonId: 'unit-exam:soc-u2' });
    const { InMemoryStoreService } = require('../../../dist/apps/api/src/infrastructure/in-memory-store.service.js');
    const store = app.get(InMemoryStoreService);
    // Simulate an actual pre-update snapshot in the isolated database.
    await store.transaction(() => {
      const row = store.find('classroomSessions', { id: saved.id });
      row.contentFingerprint = 'legacy-unit-content'; delete row.lesson.assessment;
      row.lesson.questions = [{ id: 'legacy-unit-q', prompt: '旧版保留题：共享规范与情境。', options: ['甲', '乙', '丙', '丁'], hint: '旧提示' }];
      row.answerKeys = { 'legacy-unit-q': { answer: 2, explanation: '旧版量规：丙。' } };
    });
    const resumed = await call('post', base + '/sessions', { lessonId: 'unit-exam:soc-u2' });
    expect(resumed.id).toBe(saved.id); expect(resumed.lesson.questions[0].id).toBe('legacy-unit-q');
    const current = await call('post', base + '/sessions', { lessonId: 'unit-exam:soc-u2', useCurrentVersion: true });
    expect(current.id).not.toBe(saved.id); expect(current.lesson.questions).toHaveLength(12);
    expect(current.contentStatus).toBe('current');
    const old = await call('get', base + '/sessions/' + saved.id);
    expect(old.contentStatus).toBe('archived'); expect(old.lesson.questions).toHaveLength(1);
    expect(old).not.toHaveProperty('answerKeys');
    const answer = await call('post', base + '/sessions/' + saved.id + '/answers', { questionId: 'legacy-unit-q', selectedIndex: 2, requestKey: randomUUID() });
    expect(answer.answers[0]).toMatchObject({ correct: true, explanation: '旧版量规：丙。' });
    await call('post', base + '/sessions/' + saved.id + '/answers', { questionId: current.lesson.questions[0].id, selectedIndex: 0, requestKey: randomUUID() }, parent, 404);
    const catalog = await call('get', base + '/catalog');
    expect(catalog.archivedSessions).toContainEqual(expect.objectContaining({ sessionId: saved.id, total: 1, answered: 1 }));
    expect(catalog.progress.some((row: any) => row.sessionId === saved.id)).toBe(false);
    expect((await call('get', base + '/catalog', undefined, other)).archivedSessions).toEqual([]);
    await app.close(); await boot();
    expect((await call('get', base + '/sessions/' + saved.id)).answers).toEqual(answer.answers);
    expect((await call('get', base + '/sessions/' + current.id)).lesson).toEqual(current.lesson);
  });

  it('synthesizes one exact subtitle unit, rejects invalid indices and restores the sentence cursor', async () => {
    const session = await call('post', base + '/sessions', { lessonId: 'soc-4-1-1' });
    const step = session.lesson.steps[0], units=session.presentation.tracks[step.id].units,sentences = units.map((unit:any)=>unit.text);
    const { SpeechService } = require('../../../dist/apps/api/src/modules/ai/speech.service.js');
    const synthesize = vi.spyOn(app.get(SpeechService), 'synthesize').mockResolvedValue({ content: Buffer.alloc(44), contentType: 'audio/wav', provider: 'minimax' });
    try {
      await request(app.getHttpServer()).post('/api' + base + '/sessions/' + session.id + '/narration/' + step.id)
        .set('Authorization', 'Bearer ' + parent.token).send({ sentenceIndex: 1,presentationVersion:session.presentation.version,unitId:units[1].id }).expect(201);
      expect(synthesize).toHaveBeenCalledWith(sentences[1], undefined, expect.any(AbortSignal), 'adult');
      await call('post', base + '/sessions/' + session.id + '/narration/' + step.id, { sentenceIndex: sentences.length }, parent, 400);
      expect(synthesize).toHaveBeenCalledTimes(1);
      await call('patch', base + '/sessions/' + session.id, { expectedRevision: 0, cursor: 0, revealed: 1, sentenceCursor: sentences.length }, parent, 400);
      await call('patch', base + '/sessions/' + session.id, { expectedRevision: 0, cursor: 0, revealed: 1, sentenceCursor: 1 });
    } finally { synthesize.mockRestore(); }
    await app.close(); await boot();
    expect((await call('get', base + '/sessions/' + session.id)).sentenceCursor).toBe(1);
  });

  it('persists supplemental board with its original page and keeps it private after restart', async () => {
    const session = await call('post', base + '/sessions', { lessonId: 'soc-3-1-1' });
    await call('patch', base + '/sessions/' + session.id, { expectedRevision: 0, cursor: 3, revealed: 4 });
    const { XiaojiuChatService } = require('../../../dist/apps/api/src/modules/ai/xiaojiu-chat.service.js');
    const board = { title: '先观察规则，再核查解释', points: ['记录情境中的规则与反例。'], diagram: null };
    const reply = vi.spyOn(app.get(XiaojiuChatService), 'reply').mockResolvedValue({ reply: '可以比较两个匿名情境中的规则。',
      evidenceIds: [], modelId: 'fixture', modelName: '课堂测试模型', board });
    const command = { message: '如何验证规则的影响？', questionId: session.lesson.questions[0].id, requestKey: randomUUID() };
    try {
      const answered = await call('post', base + '/sessions/' + session.id + '/messages', command);
      expect(answered.messages.at(-1).board).toEqual({ ...board, page: 1 });
      expect(reply).toHaveBeenCalledWith(expect.objectContaining({ classroomBoard: true }));
      expect(JSON.parse((reply.mock.calls[0][0] as { context: string }).context).practiceQuestion.id).toBe(command.questionId);
      const replay = await call('post', base + '/sessions/' + session.id + '/messages', command);
      expect(replay.messages).toEqual(answered.messages); expect(reply).toHaveBeenCalledTimes(1);
      await call('get', base + '/sessions/' + session.id, undefined, other, 403);
      await call('post', base + '/sessions/' + session.id + '/messages', command, other, 403);
    } finally { reply.mockRestore(); }
    await app.close(); await boot();
    const reloaded = await call('get', base + '/sessions/' + session.id);
    expect(reloaded.messages.at(-1).board).toEqual({ ...board, page: 1 });
    const assistedAnswer = await call('post', base + '/sessions/' + session.id + '/answers', { questionId: command.questionId, selectedIndex: 0, requestKey: randomUUID(), hintUsed: false });
    expect(assistedAnswer.answers[0].hintUsed).toBe(true);
  });

  it('rejects invalid or stale progress, then restores frozen content, answers and project text after restart', async () => {
    let session = await call('post', base + '/sessions', { lessonId: 'soc-2-1-1' });
    await call('patch', base + '/sessions/' + session.id, { expectedRevision: 0, cursor: 900, revealed: 901 }, parent, 400);
    await call('patch', base + '/sessions/' + session.id, { expectedRevision: 0, cursor: 0, revealed: 1, completed: true }, parent, 400);
    session = await call('patch', base + '/sessions/' + session.id, { expectedRevision: 0, cursor: 2, revealed: 3, projectDraft: '匿名观察：图书馆的安静规范与提醒方式。' });
    await call('patch', base + '/sessions/' + session.id, { expectedRevision: 0, cursor: 1, revealed: 2 }, parent, 409);
    session = await call('post', base + '/sessions/' + session.id + '/answers', { questionId: session.lesson.questions[0].id, selectedIndex: null, requestKey: randomUUID() });
    const fingerprint = session.contentFingerprint;
    await app.close(); await boot();
    const restored = await call('get', base + '/sessions/' + session.id);
    expect(restored.contentFingerprint).toBe(fingerprint);
    expect(restored).toMatchObject({ cursor: 2, revealed: 3, projectDraft: '匿名观察：图书馆的安静规范与提醒方式。' });
    expect(restored.answers[0].skipped).toBe(true);
    expect(restored.lesson).toEqual(session.lesson);
    const { accountRecords, portableRecords } = require('../../../dist/apps/api/src/modules/privacy/privacy-records.js');
    const { InMemoryStoreService } = require('../../../dist/apps/api/src/infrastructure/in-memory-store.service.js');
    const store = app.get(InMemoryStoreService);
    await store.requestContext(() => {
      const exported = portableRecords(accountRecords(store, parent.user.id, parent.user.principal), parent.user.id);
      expect(exported.classroomSessions.some((row: any) => row.id === session.id)).toBe(true);
      expect(JSON.stringify(exported.classroomSessions)).not.toContain('answerKeys');
      expect(JSON.stringify(exported.classroomSessions)).not.toContain('requestKey');
    });
  });

  it('restores edited calendar confirmation, time and completion after a SQLite restart', async () => {
    const created = await call('post', '/students', { nickname: '日历持久化', grade: 5, preferredSessionMinutes: 15,
      defaultVersionMap: { math: '', chinese: '', english: '' } });
    const studentId = created.profile.id;
    const event = await call('post', '/learning/studio/calendar/events', { studentId, subject: 'math',
      title: '日历重启验证', description: '核对完成状态', startsAt: '2026-11-02T10:00:00Z', endsAt: '2026-11-02T10:25:00Z', requestKey: randomUUID() });
    const changed = await call('post', '/learning/studio/calendar/events/' + event.id + '/update', { expectedRevision: 0,
      startsAt: '2026-11-03T11:00:00Z', endsAt: '2026-11-03T11:40:00Z', confirmed: false, status: 'completed' });
    await app.close(); await boot();
    const overview = await call('get', '/learning/studio/overview?studentId=' + studentId + '&subject=math');
    expect(overview.integrations.events.find((row: any) => row.id === event.id)).toEqual(changed);
    await call('post', '/learning/studio/calendar/batch-remove', { ids: [event.id] });
    await app.close(); await boot();
    const removed = await call('get', '/learning/studio/overview?studentId=' + studentId + '&subject=math');
    expect(removed.integrations.events).toHaveLength(0);
  });
});
