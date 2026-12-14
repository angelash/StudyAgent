import { afterEach, describe, expect, it, vi } from 'vitest';
import { courseLibraryHref, readCourseFilters, filterLibraryCourses, sourceCourseCredit, type LibraryCourse } from '../../../web/app/studio/course-library-state';
import { courseOrigin } from '../modules/learning/course-origin';
import { learningContextIssue, readLearningContext, saveLearningContext } from '../../../web/lib/learning-context';
import { legacyWorkspaceHref, workspaceArea, workspaceEntries, workspaceHighlight, workspaceHref, workspaceLoginDestination } from '../../../web/lib/workspace-navigation';

describe('workspace learning object and legacy navigation boundaries',()=>{
  it('keeps grade, query and learner when returning from class and preserves explicit adult scope',()=>{
    const url = new URL(courseLibraryHref('?returnStudent=c&returnSubject=math&courseQuery=万&courseGrade=4'), 'http://study.test');
    expect([...url.searchParams.keys()]).toEqual(expect.arrayContaining(['student','subject','courseQuery','courseGrade']));
    expect(url.searchParams.get('student')).toBe('c');
    const rows: LibraryCourse[] = [3,4,undefined].map(grade=>({ id:String(grade),grade,title:'万',type:'primary',source:'material',
      total:1,viewed:0,state:'new',lastStudied:null,added:null,searchText:'万' }));
    expect(filterLibraryCourses(rows,readCourseFilters(url.search))).toEqual([rows[1]]);
    expect(filterLibraryCourses(rows,readCourseFilters('?courseGrade=unknown'))).toEqual([rows[2]]);
    expect(readCourseFilters('?courseGrade=14').grade).toBe('all');
    expect(courseLibraryHref('?courseScope=adult')).toBe('/studio?view=courses&courseScope=adult');
  });
  it('reads genuine book grade from imported provenance and never from a different learner',()=>{
    const original = {subject:'math' as const,ownerUserId:'a',studentId:'b',requests:[
      {key:'primary-library-v1:math:4:upper:1',kind:'import-primary-library-v1',hash:'h'}]};
    expect(courseOrigin(original)).toEqual({grade:4,origin:'primary-library'});
    expect(sourceCourseCredit(courseOrigin(original).origin)).toEqual({label:'小学课程库导入',practice:'随堂练习'});
    expect(sourceCourseCredit('study-template')).toEqual({label:'StudyAgent 自编课',practice:'自编练习'});
    expect(sourceCourseCredit(undefined)).toBeNull();
    expect(courseOrigin({...original,requests:[]},original)).toEqual({grade:4,origin:'primary-library'});
    expect(courseOrigin({...original,studentId:'c'},original)).toEqual({});
    expect(courseOrigin({...original,subject:'english'})).toEqual({});
    expect(courseOrigin({...original,requests:[{...original.requests[0],kind:'create'}]})).toEqual({});
  });
  afterEach(()=>vi.unstubAllGlobals());
  it('rejects contradictory aliases, mixed adult/child intent and unsupported subjects',()=>{
    expect(learningContextIssue('?student=child-a&studentId=child-b')).toContain('不一致');
    expect(learningContextIssue('?student=child-a&studentId=child-a')).toBeNull();
    expect(learningContextIssue('?student=child-a&courseScope=adult')).toContain('同时选择');
    expect(learningContextIssue('?audience=independent&studentId=child-a')).toContain('同时选择');
    expect(learningContextIssue('?subject=unsupported')).toContain('学科');
    expect(learningContextIssue('?student=child-a&student=child-b')).toContain('重复');
  });
  it('adapts old home and report URLs explicitly and rejects unsafe login destinations',()=>{
    expect(legacyWorkspaceHref('home',{student:'child-a',subject:'english',token:'private'})).toBe('/studio?student=child-a&subject=english');
    expect(legacyWorkspaceHref('reports',{student:'child-a',studentId:'child-b',subject:'math'})).toBe('/studio/reports?student=child-a&studentId=child-b&subject=math&tab=knowledge');
    expect(workspaceLoginDestination('/studio/classroom?session=original&lesson=lesson-a','parent')).toBe('/studio/classroom?session=original&lesson=lesson-a');
    for(const value of ['https://elsewhere.test','//elsewhere.test','/\\elsewhere.test','/parent/login','/studio?token=secret','/studio?returnTo=//elsewhere.test','/studio\n'])expect(workspaceLoginDestination(value,'parent')).toBe('/studio');
    expect(workspaceLoginDestination('/parent/access?studentId=child-a','student')).toBe('/studio');
  });
  it('does not restore a child into explicit or saved self learning, or another actor',()=>{
    const values=new Map<string,string>();vi.stubGlobal('sessionStorage',{getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)});
    saveLearningContext('parent-a',{studentId:'child-a',subject:'english'});
    expect(readLearningContext('parent-a','?courseScope=adult')).toEqual({studentId:undefined,subject:'english',audience:'self'});
    expect(readLearningContext('parent-b','').studentId).toBeUndefined();
    saveLearningContext('parent-a',{studentId:'stale-child',subject:'math',audience:'self'});
    expect(readLearningContext('parent-a','').audience).toBe('self');expect(readLearningContext('parent-a','').studentId).toBeUndefined();
    expect(readLearningContext('parent-a','?student=child-b').studentId).toBe('child-b');
  });
  it('preserves object intent when navigating and adapts historical areas',()=>{
    expect(workspaceHref('tasks',{studentId:'child-a',subject:'english'})).toBe('/studio/tasks?studentId=child-a&subject=english');
    expect(workspaceHref('courses',{studentId:'stale-child',subject:'math',audience:'self'})).toBe('/studio?view=courses&courseScope=adult');
    expect(workspaceHref('tasks',{subject:'math',audience:'self'})).toBe('/studio/tasks?audience=independent');
    expect(workspaceArea('/library/practice/review','')).toBe('materials');
    expect(workspaceArea('/student/assessment','?view=plan')).toBe('tasks');
    expect(workspaceArea('/student/assessment','?session=old','reports')).toBe('reports');
    expect(workspaceArea('/admin/imports','')).toBe('admin');
  });
  it('shows five primary entries and keeps the folded areas reachable as deep links',()=>{
    expect(workspaceEntries.map(entry=>entry.label)).toEqual(['首页','课程','资料','日历','历史']);
    expect(workspaceEntries.every(entry=>entry.view)).toBe(true);
    expect(workspaceHighlight('tasks')).toBe('home');
    expect(workspaceHighlight('assessment')).toBe('profiles');
    expect(workspaceHighlight('reports')).toBe('profiles');
    expect(workspaceHighlight('whiteboards')).toBe('history');
    expect(workspaceHighlight('calendar')).toBe('calendar');
    expect(workspaceArea('/studio','?view=tasks')).toBe('home');
    expect(workspaceArea('/studio/reports','')).toBe('reports');
    expect(workspaceHref('reports',{studentId:'child-a',subject:'math'})).toBe('/studio/reports?studentId=child-a&subject=math');
    expect(workspaceHref('whiteboards',{subject:'math',audience:'self'})).toBe('/studio/whiteboards?audience=independent');
  });
});
