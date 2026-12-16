import { describe, expect, it } from 'vitest';
import type { ClassroomCatalog, SourceCourseSummary } from '@study-agent/contracts';
import { classroomVisits, filterLibraryCourses, independentCourseAction, libraryCourses, readCourseFilters,
  sourceCourseBasis, sourceLessonHref } from '../../../web/app/studio/course-library-state';

describe('topic, materials and reading history in the course library', () => {
  it('keeps the earlier teaching credit and resumes the newer practice version',()=>{
    const old = {lessonId:'a',sessionId:'old',updatedAt:'2026-12-10',cursor:3,completed:true};
    const now = {...old,sessionId:'new',updatedAt:'2026-12-16',cursor:1,completed:false,correct:0,answered:0,createdAt:'2026-12-16'};
    const catalog = {course:{id:'soc',title:'示例',units:[{lectures:[{lessons:[{id:'a'}]}]}]},
      readingProgress:[old],progress:[now]} as unknown as ClassroomCatalog;
    expect(classroomVisits(catalog).map(row=>row.sessionId)).toEqual(['new','old']);
    expect(libraryCourses([],catalog)[0]).toMatchObject({lastStudied:now.updatedAt,viewed:1});
  });
  const topic:SourceCourseSummary = {
    id:'revision',title:'平均数',goal:'学习统计',status:'active',lessonCount:2,viewed:0,subject:null,studentId:null,
    lastLessonId:'source:family:1',nextLessonId:'source:family:1',lastSessionId:'saved',lastStudied:'2026-12-16T10:00:00Z',
    createdAt:'2026-12-10T10:00:00Z',updatedAt:'2026-12-16T10:00:00Z',origin:'ai-topic',topicSource:'topic',
    units:[{title:'理解总量',objective:'平均分',lessonIndices:[0]},{title:'验证',objective:'解释误差',lessonIndices:[1]}],
    lessonTitles:['移多补少','零值和缺失值']
  };
  it('uses the actual source and searches lesson and unit titles without attaching fictional PDF metadata', () => {
    const material = {...topic,id:'file',origin:undefined,topicSource:undefined,units:undefined,
      lessonTitles:undefined,materialKinds:['text' as const],lastStudied:null};
    const rows = libraryCourses([],null,[material,topic]);
    expect(sourceCourseBasis(topic)).toBe('仅按主题生成');
    expect(sourceCourseBasis({...topic,topicSource:'search'})).toBe('主题与检索摘要');
    expect(sourceCourseBasis(material)).toContain('文字');
    for (const query of ['AI主题课','移多补少','理解总量']) {
      const options = readCourseFilters('?courseSource=ai-topic&courseQuery='+query);
      expect(options.source).toBe('ai-topic');
      expect(filterLibraryCourses(rows,options).map(row=>row.id)).toEqual(['revision']);
    }
    expect(filterLibraryCourses(rows,readCourseFilters('?courseQuery=PDF'))).toEqual([]);
    expect(independentCourseAction(rows)?.id).toBe('revision');
    const finished = {...topic,id:'read',viewed:2,lastStudied:'2026-12-17T10:00:00Z'};
    expect(independentCourseAction(libraryCourses([],null,[topic,finished]))?.id).toBe('read');
  });
  it('keeps the exact revision and session, never reuses a session across lessons, and reopens archived records only', () => {
    const href = (course:SourceCourseSummary) => new URL(sourceLessonHref(course),'http://study.test');
    expect(Object.fromEntries(href(topic).searchParams)).toMatchObject({
      sourceCourseId:'revision',lesson:'source:family:1',session:'saved',courseScope:'adult'
    });
    expect(href({...topic,nextLessonId:'source:family:2'}).searchParams.has('session')).toBe(false);
    expect(href({...topic,nextLessonId:'source:family:2',nextSessionId:'second'}).searchParams.get('session')).toBe('second');
    const old = {...topic,status:'archived' as const,nextLessonId:'source:family:2'};
    expect(href(old).searchParams.get('session')).toBe('saved');
    expect(href({...old,lastSessionId:null}).pathname).toBe('/studio/source-courses');
    expect(libraryCourses([],null,[old])).toHaveLength(0);
    const child = href({...topic,subject:'math',studentId:'child'}).searchParams;
    expect(child.get('returnStudent')).toBe('child');
    expect(child.has('courseScope')).toBe(false);
    const lastPractice={sessionId:'practice',lessonId:'source:family:2',answered:1,total:3,at:topic.lastStudied!,lessonTitle:'乙'};
    const practice=new URL(sourceLessonHref({...topic,lastPractice},'practice'),'http://study.test');
    expect(Object.fromEntries(practice.searchParams)).toMatchObject({tab:'practice',session:'practice',lesson:'source:family:2'});
  });
});
