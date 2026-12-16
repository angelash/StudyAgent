import { describe, expect, it } from 'vitest';
import { classroomMaterialNotice, courseOrigin, publishedCourseUnits } from './course-origin';

describe('classroom attribution comes from the immutable family source', () => {
  const lesson = {subject:'math' as const,ownerUserId:'owner',studentId:'learner',requests:[]};
  const imported = {...lesson,requests:[{kind:'import-primary-library-v1',key:'primary-library-v1:math:4:upper:1',hash:'fixture'}]};
  it('distinguishes self-authored material from generated lessons and labels revisions',()=>{
    expect(classroomMaterialNotice(lesson,imported,true)).toContain('小学课程库（4年级）的修订版');
    expect(courseOrigin(imported)).toMatchObject({grade:4,origin:'primary-library'});
    expect(classroomMaterialNotice(lesson,lesson,false)).toBeUndefined();
    expect(classroomMaterialNotice(lesson,null,true)).toBeUndefined();
  });
  it('cannot infer grade across subjects, owners or learners',()=>{
    for (const other of [{subject:'english' as const},{ownerUserId:'other'},{studentId:'somebody'}]) {
      expect(classroomMaterialNotice(lesson,{...imported,...other},true)).toBeUndefined();
    }
  });
  it('projects only a complete, non-overlapping unit map and drops removed lessons', () => {
    const lessons = ['甲','乙','丙'].map(title=>({title}));
    const a = {title:'起步',objective:'比较',lessonIndices:[0,1]};
    const b = {title:'迁移',objective:'应用',lessonIndices:[2]};
    const outline = {units:[a,b],lessons};
    expect(publishedCourseUnits(outline, lessons)).toEqual([a,b]);
    expect(publishedCourseUnits(outline, lessons.slice(1))).toEqual([{...a,lessonIndices:[0]},{...b,lessonIndices:[1]}]);
    expect(publishedCourseUnits(outline, [{title:'新课'}])).toBeUndefined();
    expect(publishedCourseUnits({...outline,units:[a,a]}, lessons)).toBeUndefined();
    expect(publishedCourseUnits(undefined, lessons)).toBeUndefined();
  });
});
