import type { PersonalCalendarCourse } from '@study-agent/contracts';
import type { InMemoryStoreService } from '../../infrastructure/in-memory-store.service';
import { classroomCourse, classroomLesson } from './classroom-curriculum';
import { publishedSourceCheck } from './source-course-check-classroom';
import { sourceCourseProjectDefinition } from './source-course-project';
import { sourceDigest } from './source-course-content';
import { courseSourceStatus } from './source-course-selection';

export type CalendarSource = { course:PersonalCalendarCourse; fingerprint:string };

/** The personal schedule only references confirmed lessons. Never mix in a child's courses or candidate content. */
function builtinCourse():PersonalCalendarCourse {
  const builtin=classroomCourse();
  const lessons=builtin.units.flatMap(unit=>unit.lectures.flatMap(lecture=>lecture.lessons.map(lesson=>({
    lessonId:lesson.id,title:lesson.title,minutes:15,
    practiceQuestions:classroomLesson(lesson.id)?.questions.length??0,
    href:'/studio/classroom?'+new URLSearchParams({lesson:lesson.id})
  }))));
  const load={
    projects:builtin.units.filter(unit=>unit.project).length,
    checkQuestions:builtin.units.reduce((sum,unit)=>sum+(classroomLesson('unit-exam:'+unit.id)?.questions.length??0),0),
    practiceQuestions:lessons.reduce((sum,row)=>sum+row.practiceQuestions,0)
  };
  return {courseKind:'classroom',courseId:builtin.id,courseTitle:builtin.title,lessons,load};
}
const independent=builtinCourse();
export function personalCalendarCourses(store:InMemoryStoreService,ownerUserId:string) {
  const result:CalendarSource[]=[{
    course:structuredClone(independent),
    fingerprint:sourceDigest([ownerUserId,independent.courseId,independent.lessons.map(item=>[item.lessonId,item.title,item.minutes])])
  }];
  const courses=store.select('sourceCourses',{ownerUserId,studentId:null,status:'active'});
  for (const row of courses) {
    if (!row.confirmedAt || !row.result?.lessons.length || !row.fingerprint || courseSourceStatus(store,row)!=='current') continue;
    const course:PersonalCalendarCourse={
      courseKind:'source',courseId:row.id,courseTitle:row.result.title,
      load:{
        projects:sourceCourseProjectDefinition(row)?1:0,
        checkQuestions:(publishedSourceCheck(store,row)?.content?.questions.length??0)+
          (publishedSourceCheck(store,row,undefined,'baseline')?.content?.questions.length??0),
        practiceQuestions:row.result.lessons.reduce((sum,item)=>sum+item.questions.length,0)
      },
      lessons:row.result.lessons.map((lesson,index)=>{
        const lessonId=row.lessonIds?.[index]??'source:'+row.id+':'+(index+1);
        return {lessonId,title:lesson.title,minutes:row.input.minutesPerSession,practiceQuestions:lesson.questions.length,
          href:'/studio/classroom?'+new URLSearchParams({sourceCourseId:row.id,lesson:lessonId})};
      })
    };
    result.push({course,fingerprint:sourceDigest([ownerUserId,row.id,row.confirmedAt,row.fingerprint,
      course.lessons.map(item=>[item.lessonId,item.title,item.minutes])])});
  }
  return result;
}
