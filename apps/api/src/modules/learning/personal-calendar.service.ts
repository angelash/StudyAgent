import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { courseCalendarInputSchema, type CourseCalendarInput, type PersonalCalendarEvent,
  type PersonalCalendarMoveInput, type PersonalCalendarPlan, type PersonalCalendarView } from '@study-agent/contracts';
import { z } from 'zod';
import { validate } from '../../common/validation';
import { InMemoryStoreService,type InMemoryUserAccount } from '../../infrastructure/in-memory-store.service';
import { buildCourseCalendarPreview } from './course-calendar-preview';
import { renderIcs } from './ics-calendar';
import { personalCalendarCourses } from './personal-calendar-courses';
import { planView,type PersonalCalendarRecord } from './personal-calendar-record';
import { previewPersonalMove, sessionConflict } from './personal-calendar-time';
import { sourceDigest } from './source-course-content';

const requestKey=z.string().min(8).max(180);
const fingerprint=z.string().regex(/^[a-f0-9]{64}$/);
const fields={eventId:z.string().min(1).max(180),expectedRevision:z.number().int().min(0)};
const moveFields={...fields,localDate:z.iso.date(),localTime:z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)};
const moveSchema=z.object(moveFields).strict();
const confirmSchema=z.object({input:courseCalendarInputSchema,fingerprint,requestKey}).strict();
const saveMoveSchema=z.object({...moveFields,fingerprint,requestKey}).strict();
const statusSchema=z.object({...fields,status:z.enum(['scheduled','completed','skipped']),requestKey}).strict();

type Context={plans:PersonalCalendarRecord[];courses:ReturnType<typeof personalCalendarCourses>};
const busy=(context:Context,except?:string)=>context.plans.flatMap(plan=>plan.events.filter(row=>row.id!==except && row.status!=='skipped'));
const current=(context:Context,plan:PersonalCalendarRecord)=>context.courses.some(row=>row.fingerprint===plan.courseFingerprint);
function findEvent(context:Context,command:{eventId:string;expectedRevision:number}) {
  const plan=context.plans.find(item=>item.events.some(row=>row.id===command.eventId));
  const event=plan?.events.find(row=>row.id===command.eventId);
  if (!plan || !event) throw new NotFoundException('没有找到本人的课程安排。');
  if (command.expectedRevision!==event.revision) throw new ConflictException('课程安排已更新，请重新读取。');
  return {plan,event};
}

function replay(context:Context,key:string,hash:string) {
  for (const plan of context.plans) {
    const previous=plan.commands.find(row=>row.key===key);
    if (!previous) continue;
    if (previous.hash!==hash) throw new ConflictException('该请求标识已用于其他日历操作。');
    const result=structuredClone(previous.result);
    if ('href' in result && !current(context,plan)) result.href=null;
    return result;
  }
}

@Injectable()
export class PersonalCalendarService {
  constructor(private readonly store:InMemoryStoreService) {}
  private context(user:InMemoryUserAccount):Context {
    if (user.role==='student') throw new ForbiddenException('本人独立课程安排不适用于学生档案。');
    return {plans:this.store.select('personalCalendarPlans',{ownerUserId:user.id}),courses:personalCalendarCourses(this.store,user.id)};
  }
  read(user:InMemoryUserAccount):PersonalCalendarView {
    const context=this.context(user);
    return {
      courses:context.courses.map(row=>row.course),
      plans:context.plans.map(planView),
      events:context.plans.flatMap(plan=>{
        const active=current(context,plan);
        return plan.events.map(row=>({...row,href:active?row.href:null}));
      }).sort((a,b)=>a.startsAt.localeCompare(b.startsAt))
    };
  }
  private build(context:Context,input:CourseCalendarInput) {
    const selected=context.courses.find(({course})=>course.courseKind===input.courseKind && course.courseId===input.courseId);
    if (!selected || input.lessonIds.some(id=>!selected.course.lessons.some(lesson=>lesson.lessonId===id)))
      throw new NotFoundException('课程或课节暂时不可用，请重新选择本人的已确认课程。');
    const rows=busy(context);
    if (rows.some(row=>row.courseKind===input.courseKind && row.courseId===input.courseId && row.status==='scheduled' && input.lessonIds.includes(row.lessonId)))
      throw new ConflictException('所选课节已有未完成安排，请在原计划中改期或跳过。');
    const {courseTitle,lessons}=selected.course;
    const events=rows.map(({startsAt,endsAt})=>({startsAt,endsAt})).sort((a,b)=>a.startsAt.localeCompare(b.startsAt));
    try {
      const preview=buildCourseCalendarPreview(input,{courseFingerprint:selected.fingerprint,courseTitle,lessons,events},new Date().toISOString());
      return {preview,courseFingerprint:selected.fingerprint};
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : '无法生成课程安排，请核对日期和课节。');
    }
  }
  preview(user:InMemoryUserAccount,input:unknown) {
    return this.build(this.context(user),validate(courseCalendarInputSchema,input)).preview;
  }
  confirm(user:InMemoryUserAccount,value:unknown):PersonalCalendarPlan {
    const context=this.context(user),command=validate(confirmSchema,value);
    const hash=sourceDigest(['confirm',command]),previous=replay(context,command.requestKey,hash);
    if (previous) return previous as PersonalCalendarPlan;
    const {preview,courseFingerprint}=this.build(context,command.input);
    if (!preview.canConfirm || !preview.entries.length || preview.fingerprint!==command.fingerprint)
      throw new ConflictException('日程或课程已变化，请重新预览并确认。');
    const {courseKind,courseId,timeZone}=preview.input, courseTitle=preview.courseTitle;
    const createdAt=new Date().toISOString(),id=this.store.nextId('personal_plan');
    const plan:PersonalCalendarRecord={id,ownerUserId:user.id,courseKind,courseId,courseTitle,courseFingerprint,
      createdAt,revision:1,input:preview.input,commands:[],events:preview.entries.map(entry=>{
        const eventId=this.store.nextId('personal_event');
        return {id:eventId,studentId:null,subject:null,courseId,courseKind,courseTitle,planId:id,planSessionId:entry.entryId,
          connectorId:'studyagent',source:'studyagent',title:entry.title,description:courseTitle,
          startsAt:entry.startsAt,endsAt:entry.endsAt,localDate:entry.localDate,localTime:entry.localTime,timeZone,
          lessonId:entry.lessonId,href:entry.href,externalUid:'studyagent:'+eventId,createdAt,allDay:false,confirmed:true,status:'scheduled',revision:1};
      })};
    const result=planView(plan);
    plan.commands.push({key:command.requestKey,hash,result});
    this.store.append('personalCalendarPlans',plan);
    return result;
  }
  private moving(context:Context,input:PersonalCalendarMoveInput) {
    const {plan,event}=findEvent(context,input);
    if (event.status!=='scheduled' || !current(context,plan)) throw new ConflictException('只有可用课程中待完成的安排可以改期。');
    return {plan,event,preview:previewPersonalMove(plan,event,input,busy(context,event.id),Date.now())};
  }
  movePreview(user:InMemoryUserAccount,input:unknown) {
    return this.moving(this.context(user),validate(moveSchema,input)).preview;
  }
  private save(context:Context,plan:PersonalCalendarRecord,event:PersonalCalendarEvent,key:string,hash:string) {
    event.revision++;
    plan.revision++;
    const result={...event,href:current(context,plan)?event.href:null};
    plan.commands.push({key,hash,result});
    return result;
  }
  move(user:InMemoryUserAccount,value:unknown) {
    const context=this.context(user),command=validate(saveMoveSchema,value),{fingerprint,requestKey,...input}=command;
    const hash=sourceDigest(['move',command]),previous=replay(context,requestKey,hash);
    if (previous) return previous as PersonalCalendarEvent;
    const {plan,event,preview}=this.moving(context,input);
    if (!preview.canConfirm || !preview.startsAt || !preview.endsAt || preview.fingerprint!==fingerprint)
      throw new ConflictException('原安排或忙碌时段已变化，请重新预览改期。');
    Object.assign(event,{localDate:input.localDate,localTime:input.localTime,startsAt:preview.startsAt,endsAt:preview.endsAt});
    return this.save(context,plan,event,requestKey,hash);
  }
  status(user:InMemoryUserAccount,value:unknown) {
    const context=this.context(user),command=validate(statusSchema,value);
    const hash=sourceDigest(['status',command]),previous=replay(context,command.requestKey,hash);
    if (previous) return previous as PersonalCalendarEvent;
    const {plan,event}=findEvent(context,command);
    if (event.status===command.status || (event.status!=='scheduled' && command.status!=='scheduled'))
      throw new ConflictException('请从当前任务状态选择下一步。');
    if (command.status!=='skipped' && !current(context,plan)) throw new ConflictException('当前课程已不可用。');
    if (command.status==='scheduled') {
      const others=busy(context,event.id);
      if (sessionConflict(event,others) || others.some(row=>row.startsAt<event.endsAt && event.startsAt<row.endsAt))
        throw new ConflictException('该课节或原时段已有其他课程安排。');
    }
    event.status=command.status;
    return this.save(context,plan,event,command.requestKey,hash);
  }
  exportCalendar(user:InMemoryUserAccount) {
    const events=this.read(user).events.map(event=>({
      uid:event.externalUid,title:event.title.replace(/\r/g,''),description:event.description.replace(/\r/g,''),
      startsAt:event.startsAt,endsAt:event.endsAt,sequence:event.revision,
      status:event.status==='skipped'?'CANCELLED' as const:'CONFIRMED' as const
    }));
    return {filename:'studyagent-personal-calendar.ics',content:renderIcs('StudyAgent 本人课程',events)};
  }
}
