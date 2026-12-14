import { describe, expect, it } from 'vitest';
import { classroomMaterialNotice, courseOrigin } from './course-origin';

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
});
