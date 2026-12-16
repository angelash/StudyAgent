import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { beforeAll,afterAll,describe,it,expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';

describe('personal calendar ownership and explicit scheduling',()=>{
  const directory=mkdtempSync(join(tmpdir(),'study-calendar-'));
  const names=['NODE_ENV','STUDY_STORAGE','STUDY_DATA_DIR','STUDY_WORKER_ENABLED','STUDY_SEED_FOUNDATION'] as const;
  const prior=Object.fromEntries(names.map(n=>[n,process.env[n]]));
  const base='/api/learning/studio/personal-calendar';
  let app:any,owner:any,other:any,store:any;
  async function boot() {
    const {AppModule}=require('../../../dist/apps/api/src/app.module.js');
    app=await NestFactory.create(AppModule,{logger:false});
    app.setGlobalPrefix('api'); await app.init();
    store=app.get(require('../../../dist/apps/api/src/infrastructure/in-memory-store.service.js').InMemoryStoreService);
  }
  beforeAll(async()=>{
    Object.assign(process.env,{NODE_ENV:'development',STUDY_STORAGE:'sqlite',STUDY_DATA_DIR:directory,
      STUDY_WORKER_ENABLED:'false',STUDY_SEED_FOUNDATION:'false'});
    await boot();
    const register=async()=>(await request(app.getHttpServer()).post('/api/auth/register')
      .send({principal:randomUUID()+'@local.test',credential:'Calendar-synthetic-only-2026'}).expect(201)).body.data;
    owner=await register();other=await register();
  });
  afterAll(async()=>{
    await app?.close();
    for (const [key,value] of Object.entries(prior)) {
      if (value===undefined) delete process.env[key]; else process.env[key]=value;
    }
    rmSync(directory,{recursive:true,force:true});
  });
  async function call(path:string,body?:object,code=body?201:200,user=owner) {
    let q=request(app.getHttpServer())[body?'post':'get'](base+path).set('Authorization','Bearer '+user.token);
    if (body) q=q.send(body);
    return (await q.expect(code)).body.data;
  }
  const day=(delta:number)=>new Date(Date.now()+86400000*delta).toISOString().slice(0,10);

  it('persists only an explicit preview, rechecks slots, preserves previous completions and exports stable event IDs',async()=>{
    const initial=await call(''),course=initial.courses.find((row:any)=>row.courseKind==='classroom');
    expect(initial.events).toEqual([]);
    expect(course.load.practiceQuestions).toBeGreaterThan(0);
    expect(course.load.projects).toBeGreaterThan(0);
    expect(course.load.checkQuestions).toBeGreaterThan(0);
    const input={courseKind:course.courseKind,courseId:course.courseId,lessonIds:[course.lessons[0].lessonId,course.lessons[1].lessonId],
      startDate:day(2),targetDate:day(9),timeZone:'UTC',weekdays:[1,2,3,4,5,6,7],dailyBudgetMinutes:60,localTime:'10:00'};
    await call('/preview',{...input,studentId:'foreign'},400);
    await call('/preview',{...input,lessonIds:['unknown']},404);
    const preview=await call('/preview',input);
    expect(preview.canConfirm).toBe(true);
    expect((await call('')).plans).toEqual([]);
    const confirm={input:preview.input,fingerprint:preview.fingerprint,requestKey:randomUUID()};
    await call('/confirm',{...confirm,fingerprint:'0'.repeat(64)},409);
    const plan=await call('/confirm',confirm);
    expect(await call('/confirm',confirm)).toEqual(plan);
    await call('/preview',input,409);
    expect((await call('',undefined,200,other)).events).toEqual([]);
    await app.close();await boot();
    const [first,second]=(await call('')).events;
    expect(first).toMatchObject({studentId:null,subject:null,planId:plan.id,status:'scheduled'});
    const move={eventId:second.id,expectedRevision:second.revision,localDate:day(3),localTime:'10:00'};
    await call('/move-preview',move,404,other);
    expect((await call('/move-preview',{...move,localDate:first.localDate})).canConfirm).toBe(false);
    expect((await call('/move-preview',{...move,eventId:first.id})).canConfirm).toBe(false);
    const priorMove=await call('/move-preview',move);
    expect(priorMove.canConfirm).toBe(true);
    const completed={eventId:first.id,expectedRevision:first.revision,status:'completed',requestKey:randomUUID()};
    const done=await call('/status',completed);
    expect(await call('/status',completed)).toEqual(done);
    await call('/status',{...completed,status:'skipped'},409);
    await call('/move-preview',{...move,eventId:first.id,expectedRevision:done.revision},409);
    await call('/move',{...move,fingerprint:priorMove.fingerprint,requestKey:randomUUID()},409);
    const adjusted=await call('/move-preview',move);
    const command={...move,fingerprint:adjusted.fingerprint,requestKey:randomUUID()};
    const moved=await call('/move',command);
    expect(await call('/move',command)).toEqual(moved);
    expect(moved).toMatchObject({id:second.id,externalUid:second.externalUid,localDate:day(3),revision:second.revision+1});
    expect((await call('')).events).toEqual([done,moved]);
    await call('/status',{eventId:moved.id,expectedRevision:moved.revision,status:'skipped',requestKey:randomUUID()});
    const ics=await call('/export');
    expect(ics.content).toContain('UID:'+second.externalUid);
    expect(ics.content).toContain('STATUS:CANCELLED');
    expect((await call('/export',undefined,200,other)).content).not.toContain(second.externalUid);
    await store.requestContext(()=>{
      const {accountRecords,portableRecords}=require('../../../dist/apps/api/src/modules/privacy/privacy-records.js');
      const mine=portableRecords(accountRecords(store,owner.user.id,owner.user.principal),owner.user.id);
      expect(mine.personalCalendarPlans).toHaveLength(1);
      expect(JSON.stringify(mine.personalCalendarPlans)).not.toContain(command.requestKey);
      expect(store.inspect('students')).toHaveLength(0);
      expect(store.inspect('studioScheduleEvents')).toHaveLength(0);
      expect(store.inspect('practiceAttempts')).toHaveLength(0);
    });
  });
});
