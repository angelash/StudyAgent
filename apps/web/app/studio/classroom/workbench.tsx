'use client';
import type { ClassroomChatMessage, ClassroomPlaybackAnchor } from '@study-agent/contracts';
import { lessonTimeline, stepLabel } from './lesson-timeline';
import { LessonReplay } from './lesson-replay';
import { courseCraftHref } from '../../../lib/course-craft-navigation';
import { RoundingExperiment } from './rounding-experiment';
import { classroomMathMarkdown } from '@study-agent/contracts';
import { LoginLink } from '../../../components/login-link';
import { ReplyText } from '../../../components/reply-text';
import {commitWorkspaceNavigation} from '../../../lib/workspace-exit-guard';
import * as React from 'react';
import Link from 'next/link';
import type { AssistantLectureDescriptor, ClassroomTurnView, ClassroomCatalog, ClassroomLesson, ClassroomSessionView, ClassroomUnit } from '@study-agent/contracts';
import { classroomStepUnits,classroomReplyUnits,classroomReadingMs, classroomPracticeSummary } from '@study-agent/contracts';
import { apiBaseUrl, apiRequest,getAuthToken } from '../../../lib/api';
import { sharedRequest } from '../../../lib/shared-resource';
import { playClassroomAudio, readClassroomAudio, releaseClassroomAudio } from '../../../lib/classroom-audio';
import { useSessionUser } from '../../../lib/session-user';
import { XiaojiuModelPicker, useXiaojiuModels } from '../../../components/xiaojiu-model-picker';
import { useTeachingConnection } from '../../../components/teaching-connection';
import { teachingProject, teachingProjectName, teachingDisclosure } from '../../../lib/teaching-project';
import { CourseCover } from './diagram';
import { BoardStep } from './board-step';
import { useClassroomVisuals,VisualPanel,VisualImage,downloadVisualNotes,waitForVisualPrint } from './visuals';
import { ScratchPanel } from './scratch-panel';
import { PracticePanel } from './practice-panel';
import { TurnFollowup } from './quick-check';
import { useTurnDraft, type TurnContext } from './turn-draft';
import { ClassroomIcon } from './icons';
import './classroom.css';
import './practice-reference.generated.css';
import './practice-reference.css';
import { StudioNavigation } from '../studio-navigation';
import '../workspace.css';
import { WorkspaceDialog } from '../workspace-dialog';
import { useCaptionUpgrade,CaptionUpgradeControl } from './captions';
import { useClassroomTurns, ClassroomIntentPicker, ClassroomTurnStatus } from './turns';
import { ReplyBoard } from './reply-board';
import { waitForReplyReading, playReplyAudio } from './reply-reading';
import { replyBoardMarkdown } from './reply-board-notes';
import { copyCourseFilters, courseLibraryHref } from '../course-library-state';
import { readCourseVersionLocation } from '../../../lib/course-version-navigation';
import { materialsReturn, withMaterialsReturn } from '../../../lib/materials-navigation';
import { ClassroomToolTour } from './tool-tour';
import { useVoicePreview } from './voice-preview';
import { usePracticeDraft } from './practice-draft';
import { useClassroomProgress } from './progress';
import './progress.css';
import { CourseLessonStatus,CourseProjectStatus } from '../course-activity';
import { FrozenCheckSource } from './check-source';
import { CoursePanels, restoreCoursePanel, type CoursePanel } from './course-panels';
import { useServerTranscription } from './voice-transcription';
import { ActivityWorkspaceNavigation } from '../../../components/activity-workspace-navigation';
import { ClassroomRetentionDisplay } from './retention-display';
import './course-panels.css';

function Ring({ state = 'new' }: { state?: 'new' | 'started' | 'viewed' | 'correct' }) {
  return <span className="cl-ring" data-state={state} aria-label={{ new: '未开始', started: '已接触', viewed: '讲解已读', correct: '本题答对' }[state]} />;
}
function time(value: string) { return new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }); }
function lessonUrl(courseId: string, lessonId: string) {
  return '/studio/classroom?' + new URLSearchParams({ studioCourseId: courseId, lesson: lessonId });
}
export { lessonUrl };

export function ClassroomWorkbench() {
  const identity = useSessionUser();
  return <><link rel="stylesheet" href="/reference/hyperknow/font/Satoshi_Complete/Fonts/WEB/css/satoshi.css" precedence="classroom-fonts"/><link rel="stylesheet" href="/reference/hyperknow/fonts/misans/misans.css" precedence="classroom-fonts"/><ClassroomWorkspace key={identity?identity.id+':'+identity.role:identity===undefined?'pending':'signed-out'} identity={identity}/></>;
}
function ClassroomWorkspace({identity}:{identity:ReturnType<typeof useSessionUser>}){
  const [catalog, setCatalog] = React.useState<ClassroomCatalog | null>(null), [unitIndex, setUnitIndex] = React.useState(0);
  const [session, setSession] = React.useState<ClassroomSessionView | null>(null), [error, setError] = React.useState('');
  const [loading, setLoading] = React.useState(false), [panel, setPanel] = React.useState<CoursePanel>('units');
  const [initialTab, setInitialTab] = React.useState<'history' | 'practice' | 'project'>('history');
  const [expanded, setExpanded] = React.useState<string[]>([]);
  const [libraryHref, setLibraryHref] = React.useState('/studio?view=courses');
  const [lessonInfo, setLessonInfo] = React.useState<Pick<ClassroomLesson, 'id' | 'title' | 'objective'> | null>(null), [help, setHelp] = React.useState(false);
  const studio = React.useRef<string | undefined>(undefined), loadController = React.useRef<AbortController | null>(null);
  const catalogController=React.useRef<AbortController|null>(null);
  const assistController=React.useRef<AbortController|null>(null),assistEpoch=React.useRef(0);
  const [assisting,setAssisting]=React.useState<string|null>(null),[returnLecture,setReturnLecture]=React.useState(''),[returnNotice,setReturnNotice]=React.useState('');
  React.useEffect(()=>()=>{assistEpoch.current++;assistController.current?.abort();},[]);
  const sourceCourse = React.useRef<string | undefined>(undefined);
  async function assist(lectureId:string){
    if(!catalog||!identity)return;assistController.current?.abort();const controller=new AbortController();assistController.current=controller;
    const revision=++assistEpoch.current,location=window.location.pathname+window.location.search;setAssisting(lectureId);setError('');
    try{
      const value=await apiRequest<AssistantLectureDescriptor>('/ai/assistant/lecture-context?'+new URLSearchParams({courseId:catalog.course.id,lectureId}),{signal:controller.signal});
      if(controller.signal.aborted||revision!==assistEpoch.current||window.location.pathname+window.location.search!==location)return;
      if(value.courseId!==catalog.course.id||value.lectureId!==lectureId||!value.current||!/^[a-f0-9]{64}$/.test(value.fingerprint))throw Error('讲座版本未能核对，请重新打开课程。');
      window.location.assign('/studio?'+new URLSearchParams({view:'home',mode:'instant',lectureCourse:value.courseId,lecture:value.lectureId,lectureVersion:value.fingerprint}));
    }catch(error){if(!controller.signal.aborted&&revision===assistEpoch.current)setError((error as Error).message);}
    finally{if(!controller.signal.aborted&&revision===assistEpoch.current)setAssisting(null);}
  }
  React.useEffect(()=>{
    if(!catalog||session)return;const query=new URLSearchParams(window.location.search),id=query.get('lecture'),version=query.get('lectureVersion');
    if(!id)return;setReturnLecture(id);const target=document.getElementById('lecture-'+id);target?.scrollIntoView({block:'center'});target?.focus({preventScroll:true});
    if(!version||!/^[a-f0-9]{64}$/.test(version))return;const controller=new AbortController();
    void apiRequest<AssistantLectureDescriptor>('/ai/assistant/lecture-context?'+new URLSearchParams({courseId:catalog.course.id,lectureId:id,fingerprint:version}),{signal:controller.signal})
      .then(value=>{if(!controller.signal.aborted)setReturnNotice(value.current?'':'课程目录已更新，原讲座对话仍保留；此处显示当前课程内容。');})
      .catch(error=>{if(!controller.signal.aborted)setReturnNotice((error as Error).message);});
    return()=>controller.abort();
  },[catalog,session,unitIndex]);
  const refresh = React.useCallback(async () => {
    if (!identity || identity.role === 'student') return;
    catalogController.current?.abort();const controller=new AbortController();catalogController.current=controller;
    try {const value=await sharedRequest<ClassroomCatalog>('/learning/classroom/catalog',{signal:controller.signal});if(!controller.signal.aborted)setCatalog(value);}
    catch (caught) {if(!controller.signal.aborted)setError((caught as Error).message);}
  }, [identity]);
  const open = React.useCallback(async (lessonId: string, tab: 'history' | 'practice' | 'project' = 'history', studioCourseId?: string, history: 'push' | 'none' = 'push', assistance = false, savedSessionId?: string, useCurrentVersion = false, sourceCourseId?:string,sourceCheckId?:string) => {
    loadController.current?.abort(); const controller = new AbortController(); loadController.current = controller;
    setLoading(true); setError('');
    const entryQuery = new URLSearchParams(window.location.search);
    try {
      const requestedVersion=readCourseVersionLocation(window.location.search);
      if(studioCourseId&&!useCurrentVersion&&requestedVersion.kind==='invalid')throw Error(requestedVersion.message);
      const row = savedSessionId ? await apiRequest<ClassroomSessionView>('/learning/classroom/sessions/' + encodeURIComponent(savedSessionId), { signal: controller.signal }) :
        await apiRequest<ClassroomSessionView>('/learning/classroom/sessions', { method: 'POST',
          signal: controller.signal, body: JSON.stringify({ lessonId, ...(studioCourseId ? { studioCourseId,...(!useCurrentVersion&&requestedVersion.kind==='version'?{courseRevision:requestedVersion.revision}:{}) } : {}), ...(sourceCourseId?{sourceCourseId}:{}),...(sourceCheckId?{sourceCheckId}:{}), ...(useCurrentVersion ? { useCurrentVersion: true } : {}) }) });
      if (controller.signal.aborted) return;
      if (lessonId && row.lessonId !== lessonId && !useCurrentVersion || studioCourseId && row.studioCourseId !== studioCourseId || sourceCourseId&&row.sourceCourseId!==sourceCourseId||sourceCheckId&&row.sourceCheckId!==sourceCheckId) throw new Error('保存记录与当前课程入口不一致，请从课程历史重新进入。');
      const query = entryQuery; query.set('lesson', row.lessonId); query.set('session', row.id); query.set('tab', tab); if (row.studioCourseId) query.set('studioCourseId', row.studioCourseId); else query.delete('studioCourseId'); if(assistance) query.set('help','1'); else query.delete('help');
      if(useCurrentVersion)query.delete('courseRevision');
      if(row.sourceCourseId)query.set('sourceCourseId',row.sourceCourseId);else query.delete('sourceCourseId');
      if(row.sourceCheckId)query.set('sourceCheckId',row.sourceCheckId);else query.delete('sourceCheckId');
      const destination='/studio/classroom?'+query;
      commitWorkspaceNavigation(destination,()=>{
        if(controller.signal.aborted)return;
        if(history==='push')window.history.pushState(null,'',destination);else window.history.replaceState(null,'',destination);
        setInitialTab(tab);setHelp(assistance);setSession(row);studio.current=row.studioCourseId;sourceCourse.current=row.sourceCourseId;
      });
    } catch (caught) { if (!controller.signal.aborted) setError((caught as Error).message); }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }, []);
  React.useEffect(() => {
    if (!identity) return;
    void refresh();
    const restore = () => {
      setLibraryHref(courseLibraryHref(window.location.search));
      const params = new URLSearchParams(window.location.search), id = params.get('lesson');
      const requestedUnit = Number(params.get('unit') ?? 0); if (requestedUnit >= 0 && requestedUnit < 5) setUnitIndex(requestedUnit);
      setPanel(restoreCoursePanel(params.get('panel')));
      if (id || params.get('session')) void open(id ?? '', params.get('tab') === 'practice' ? 'practice' : params.get('tab') === 'project' ? 'project' : 'history', params.get('studioCourseId') ?? undefined, 'none', params.get('help') === '1', params.get('session') ?? undefined, false,params.get('sourceCourseId')??undefined,params.get('sourceCheckId')??undefined);
      else { loadController.current?.abort(); setLoading(false); setSession(null); void refresh(); }
    };
    restore(); window.addEventListener('popstate', restore);
    return () => { loadController.current?.abort();catalogController.current?.abort(); window.removeEventListener('popstate', restore); };
  }, [identity, refresh, open]);
  const firstLecture = catalog?.course.units[unitIndex]?.lectures[0]?.id;
  React.useEffect(() => { if (firstLecture) setExpanded([firstLecture]); }, [firstLecture]);
  function close() {
    setSession(null);
    const actualSubject=session?.navigationContext?.audience==='student'?session.navigationContext.subject:undefined;
    if (session?.previewCraftId && (!session.studentId || actualSubject)) {
      window.location.assign(courseCraftHref(session.studentId,actualSubject??null,session.previewCraftId));
      return;
    }
    const location = new URLSearchParams(window.location.search);
    const reportId = location.get('returnReport'), reportAtom = location.get('returnAtom');
    if (studio.current && session?.studentId && actualSubject && reportId && reportId.length <= 180) {
      const link = new URLSearchParams({ studentId: session.studentId, subject: actualSubject, session: reportId });
      if (reportAtom && reportAtom.length <= 180) link.set('reportAtom', reportAtom);
      window.location.assign('/studio/reports?' + link);
      return;
    }
    // 232 §4.2: back to the AI course tab the learner came from; a unit check returns to 验证.
    const sourcePanel=new URLSearchParams(window.location.search).get('returnPanel')??(session?.sourceCheckId?'checks':null);
    if(sourceCourse.current){
      const params=copyCourseFilters(window.location.search,new URLSearchParams({
        course:sourceCourse.current,...(sourcePanel?{panel:sourcePanel}:{}),
        ...(session?.studentId?{studentId:session.studentId,...(actualSubject?{subject:actualSubject}:{})}:{})
      }));
      if(session?.lessonId&&!session.sourceCheckId)params.set('returnLesson',session.lessonId);
      window.location.assign(withMaterialsReturn('/studio/source-courses?'+params,materialsReturn(new URLSearchParams(window.location.search).get('materialsReturn'))));
      return;
    }
    if (studio.current) {
      const params=new URLSearchParams(window.location.search), query=copyCourseFilters(window.location.search,new URLSearchParams({view:'courses',course:studio.current}));
      if(session?.studentId)query.set('student',session.studentId);if(actualSubject)query.set('subject',actualSubject);
      if(session?.lessonId)query.set('courseLesson',session.lessonId);
      if(params.get('returnUnit'))query.set('unit',params.get('returnUnit')!);if(params.get('returnPanel'))query.set('panel',params.get('returnPanel')!);
      window.location.assign('/studio?'+query); return;
    }
    const unit = catalog?.course.units.findIndex(item => item.lectures.some(lecture => lecture.lessons.some(lesson => lesson.id === session?.lessonId)) || session?.lessonId === 'unit-exam:' + item.id) ?? unitIndex;
    const selectedUnit = unit >= 0 ? unit : unitIndex; setUnitIndex(selectedUnit);
    const query=new URLSearchParams(window.location.search);for(const key of ['lesson','session','tab','help'])query.delete(key);query.set('unit',String(selectedUnit));const returnPanel=restoreCoursePanel(query.get('panel'));setPanel(returnPanel);query.set('panel',returnPanel);
    window.history.replaceState(null, '', '/studio/classroom?' + query); void refresh();
  }
  if (identity === undefined) return <div className="cl-loading" role="status">正在打开教学课堂…</div>;
  if (!identity) return <div className="cl-gate"><h1>让学习，发生在一间真正的课堂里。</h1><p>登录后保存课程、讲解断点和插问。</p><LoginLink>登录学习工作台 →</LoginLink></div>;
  if (session && session.ownerUserId !== identity.id) return <div className="cl-loading" role="status">正在切换当前账号的课堂…</div>;
  if (session) return <>{error&&<aside className="cl-session-open-notice" role="alert" aria-label="课堂切换未完成"><span>{error}</span><button onClick={()=>setError('')}>关闭课堂切换提示</button></aside>}{loading&&<aside className="cl-session-open-notice" role="status">正在读取目标课时，当前记录继续保留…</aside>}<ClassroomSession key={identity.id + ':' + session.id} initial={session} initialTab={initialTab} assistance={help} unit={catalog?.course.units.find(unit =>
    unit.lectures.some(lecture => lecture.lessons.some(lesson => lesson.id === session.lessonId)) || session.lessonId === 'unit-exam:' + unit.id)}
    onClose={close} onNext={(id, tab = 'history', useCurrentVersion = false) => void open(id, tab, studio.current, 'push', false, undefined, useCurrentVersion,sourceCourse.current)} /></>;
  const course = catalog?.course, unit = course?.units[unitIndex];
  const progress = new Map(catalog?.progress.map(row => [row.lessonId, row]) ?? []);
  const readingProgress = catalog?.readingProgress ?? catalog?.progress ?? [];
  const reading = new Map(readingProgress.map(row => [row.lessonId, row]));
  function state(id: string) { const row = reading.get(id); return row?.completed ? 'viewed' as const : row ? 'started' as const : 'new' as const; }
  const allLessons = course?.units.flatMap(unit => unit.lectures.flatMap(lecture => lecture.lessons)) ?? [];
  const recent = [...readingProgress].filter(row => allLessons.some(lesson => lesson.id === row.lessonId)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))[0];
  const next = allLessons.find(lesson => lesson.id === recent?.lessonId && !recent.completed) ?? allLessons.find(lesson => !reading.get(lesson.id)?.completed);
  return <main className="cl-shell ws-classroom-shell">
    <StudioNavigation active="courses" context={{subject:'math',audience:'self'}} recent={recent ? [{title:allLessons.find(lesson=>lesson.id===recent.lessonId)?.title ?? '继续原课堂',detail:course?.title,href:'/studio/classroom?'+new URLSearchParams({lesson:recent.lessonId,session:recent.sessionId})}] : []} />
    <div className="cl-course-layout cl-reference-directory"><aside className="cl-course-sidebar"><Link className="cl-exit-course" href={libraryHref}>× <span>退出课程</span></Link>
      <CourseCover /><div className="cl-curator"><span>S</span><div><small>策划自</small><b>StudyAgent Learning Studio</b></div></div>
      <h1>{course?.title ?? '教学课堂'}</h1><p>{course?.description}</p><details><summary>显示更多</summary><p>{course?.description}</p><p>{course?.provenance}</p><p>60 个微课 · 15 个讲座 · 5 个单元项目</p></details>
      <CoursePanels catalog={catalog} panel={panel} unitIndex={unitIndex} busy={loading}
        onPanel={value => { setPanel(value); const query = new URLSearchParams(window.location.search); query.set('unit', String(unitIndex)); query.set('panel', value); window.history.replaceState(null, '', '/studio/classroom?' + query); }}
        onUnit={index => { setUnitIndex(index); const query = new URLSearchParams(window.location.search); query.set('unit', String(index)); query.set('panel', panel); window.history.replaceState(null, '', '/studio/classroom?' + query); }}
        onPractice={(lessonId, index, sessionId) => { setUnitIndex(index); const query = new URLSearchParams(window.location.search); query.set('unit', String(index)); query.set('panel', panel); window.history.replaceState(null, '', '/studio/classroom?' + query); void open(lessonId, 'practice', undefined, 'push', false, sessionId); }}
        projectHref={index => { const target = course!.units[index], project = catalog?.projectActivities?.filter(item => item.unitId === target.id).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt))[0]; return '/studio/projects?' + copyCourseFilters(libraryHref, new URLSearchParams({ unitId: target.id, returnUnit: String(index), returnPanel: panel, ...(project ? { project: project.projectId, stage: project.stageId } : {}) })); }} />
    </aside><section className="cl-outline">
      {error && <div className="cl-error" role="alert">{error}<button onClick={() => void refresh()}>重试</button></div>}
      {returnNotice&&<div className="cl-error" role="status">{returnNotice}</div>}
      {loading && <div className="cl-open-status" role="status">正在恢复课堂…</div>}
      {identity.role === 'student' && !loading && <div className="cl-empty">请从你的学习课程中打开已审核微课。<Link href="/studio">返回课程</Link></div>}
      {course && unit && <>
        <div className="cl-unit-heading"><small>第 {unitIndex + 1} 单元，共 {course.units.length} 单元</small><h2>单元 {unitIndex + 1}：{unit.title}</h2><p>{unit.objective}</p></div>
        <Link className="cl-extend" href="/studio?view=materials"><span>▤</span><div><b>把自己的资料带进课堂</b><small>PDF、页级阅读、个性化学案与白板</small></div><span>↗</span></Link>
        <div className="cl-legend"><span><Ring state="viewed"/>讲解已读</span><span><Ring state="started"/>已接触</span><span><Ring/>未开始</span><span>▣ Project</span><span>♙ Exam</span></div>
        <div className="ws-course-route"><div className="cl-status-strip">{unit.lectures.flatMap(lecture => lecture.lessons).map(lesson => <button key={lesson.id} title={lesson.title} onClick={() => void open(lesson.id)}><Ring state={state(lesson.id)}/></button>)}
          <Link title="单元项目" href={'/studio/projects?'+copyCourseFilters(libraryHref,new URLSearchParams({unitId:unit.id,returnUnit:String(unitIndex),returnPanel:panel}))}>▣</Link><button title="单元核查" onClick={() => void open('unit-exam:' + unit.id, 'practice')}>♙</button></div>
        {next && <button className="cl-next" onClick={() => void open(next.id, 'history', undefined, 'push', false, reading.get(next.id)?.sessionId)}>▶ <span>下一步：{next.title}</span> ›</button>}</div>

        <details className="ca-journey" aria-label="本单元学习进程"><summary>学习进程 · 本单元</summary><p>讲解、练习和项目分别记录。已读、自评和AI建议不等于知识已掌握。</p><ol>{[...unit.lectures.flatMap(lecture=>lecture.lessons),{id:'unit-exam:'+unit.id,title:unit.title+'综合核查',objective:unit.objective}].map(lesson=>{const activity=catalog?.lessonActivities?.find(item=>item.lessonId===lesson.id);return <li key={lesson.id}><h3>{lesson.title}</h3><CourseLessonStatus value={activity}/><div className="ca-links">{activity?.kind!=='unit_check'&&<button onClick={()=>void open(lesson.id,'history',undefined,'push',false,activity?.reading.sessionId??undefined)}>{activity?.reading.sessionId?'继续讲解':'开始讲解'}</button>}<button onClick={()=>void open(lesson.id,'practice',undefined,'push',false,activity?.practice.sessionId??undefined)}>{activity?.practice.summary.answered?'继续本次练习':'开始练习'}</button></div></li>;})}</ol><h3>本单元项目</h3>{catalog?.projectActivities?.filter(project=>project.unitId===unit.id).length?<ul>{catalog.projectActivities.filter(project=>project.unitId===unit.id).map(project=><li key={project.projectId}><CourseProjectStatus value={project}/><div className="ca-links"><Link href={'/studio/projects?'+copyCourseFilters(libraryHref,new URLSearchParams({unitId:unit.id,project:project.projectId,stage:project.stageId,returnUnit:String(unitIndex),returnPanel:panel}))}>继续项目 →</Link></div></li>)}</ul>:<div className="ca-links"><Link href={'/studio/projects?'+copyCourseFilters(libraryHref,new URLSearchParams({unitId:unit.id,returnUnit:String(unitIndex),returnPanel:panel}))}>开始项目 →</Link></div>}</details>
        {Boolean(catalog?.archivedSessions?.length) && <details className="cl-archived-sessions"><summary>查看保留的旧版学习记录（{catalog!.archivedSessions!.length}）</summary><p>旧题和首次作答按当时版本保存。打开旧记录不会换成新题。</p><ul>{catalog!.archivedSessions!.map(saved => <li key={saved.sessionId}>
          <Link href={'/studio/classroom?' + new URLSearchParams({ lesson: saved.lessonId, session: saved.sessionId, tab: 'practice' })}>{saved.title} · 已记录 {saved.answered}/{saved.total} 题</Link><small>{new Date(saved.updatedAt).toLocaleString('zh-CN')}</small></li>)}</ul></details>}
        <div className="cl-timeline">
          {unit.lectures.map((lecture, index) => <article className="cl-lecture" key={lecture.id} id={'lecture-'+lecture.id} tabIndex={-1} data-return-target={returnLecture===lecture.id}>
            <span className="cl-timeline-icon">▧</span><header><button onClick={() => setExpanded(rows => rows.includes(lecture.id) ? rows.filter(id => id !== lecture.id) : [...rows, lecture.id])} aria-expanded={expanded.includes(lecture.id)}>
              讲次 {index + 1}：{lecture.title}</button><button className="cl-assist" disabled={loading||assisting!==null} aria-busy={assisting===lecture.id} onClick={() => void assist(lecture.id)}>{assisting===lecture.id?'正在核对…':'获取帮助'}</button></header>
            <p>{lecture.description}</p>
            {expanded.includes(lecture.id) && <div className="cl-microlessons">{lecture.lessons.map(lesson => <div className="cl-micro" key={lesson.id}>
              <span className="ws-micro-title">{lesson.title}<button className="ws-lesson-info" aria-label={'查看学习目标：' + lesson.title} onClick={() => setLessonInfo(lesson)}>⊙</button></span><button className="cl-learn" disabled={loading} onClick={() => void open(lesson.id)}>{reading.has(lesson.id) ? '▶ 继续学习' : '▶ 学习'}</button>
              <button className="cl-practice" disabled={loading} onClick={() => void open(lesson.id, 'practice')}>♧ 练习{Boolean(progress.get(lesson.id)?.answered) && <span title="已有练习记录"> ·</span>}</button><Ring state={state(lesson.id)}/>
            </div>)}</div>}
          </article>)}
          <article className="cl-lecture cl-project"><span className="cl-timeline-icon">▣</span><small>项目 · {unitIndex + 1} / 5</small><h3>{unit.project.title}</h3><p>{unit.project.brief}</p><Link className="ws-open-activity" href={'/studio/projects?'+copyCourseFilters(libraryHref,new URLSearchParams({unitId:unit.id,returnUnit:String(unitIndex),returnPanel:panel}))}>开始项目 →</Link></article>
          <article className="cl-lecture cl-exam"><span className="cl-timeline-icon">♙</span><small>单元核查</small><h3>{unit.title}综合核查</h3><p>覆盖本单元的 12 个主题，12 道新情境题保留首次作答、跳过与提示记录。</p><button onClick={() => void open('unit-exam:' + unit.id, 'practice')}>开始核查 →</button></article>
        </div>
      </>}
    </section></div>
    {lessonInfo && <WorkspaceDialog onClose={() => setLessonInfo(null)}><section className="ws-event-dialog ws-help-dialog" role="dialog" aria-modal="true" aria-label="微课学习目标"><header><h2>{lessonInfo.title}</h2><button aria-label="关闭学习目标" onClick={() => setLessonInfo(null)}>×</button></header><p>{lessonInfo.objective}</p><p>通过讲解理解概念，再用课堂题目检查。课堂记录会保留在当前账号下。</p><footer><button onClick={() => { setLessonInfo(null); void open(lessonInfo.id); }}>开始学习</button><button onClick={() => { setLessonInfo(null); void open(lessonInfo.id, 'practice'); }}>检查理解</button></footer></section></WorkspaceDialog>}
  </main>;
}

type SpeechRecognitionSession = { lang: string; interimResults: boolean; continuous: boolean; start: () => void; stop: () => void; abort: () => void;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null; onend: (() => void) | null };

function ClassroomSession({ initial, initialTab, assistance = false, unit, onClose, onNext }: { initial: ClassroomSessionView;
  initialTab: 'history' | 'practice' | 'project'; assistance?: boolean; unit?: ClassroomUnit; onClose: () => void; onNext: (id: string, tab?: 'history' | 'practice', useCurrentVersion?: boolean) => void }) {
  const [session, setSession] = React.useState(initial);
  const [playing, setPlaying] = React.useState(false), [muted, setMuted] = React.useState(!initial.speech.available);
  const [speed, setSpeed] = React.useState(1), [voice, setVoice] = React.useState(initial.speech.defaultVoice ?? '');
  const [previewMode,setPreviewMode]=React.useState<'neutral'|'current'>('neutral');
  const [dots, setDots] = React.useState(true), [handwriting, setHandwriting] = React.useState(true), [zoom, setZoom] = React.useState(100);
  const [page, setPage] = React.useState(0), [chatWidth, setChatWidth] = React.useState(360), [mobile, setMobile] = React.useState<'board' | 'chat'>('board');
  type BoardTarget = { blockId?: string; itemIndex?: number };
  const [boardLocation, setBoardLocation] = React.useState<{id:string;page:number;anchor?:BoardTarget}|null>(null);
  const boardScroll = React.useRef<HTMLDivElement>(null);
  const explicitBoard = React.useRef(false);
  const [settings, setSettings] = React.useState(false), [exit, setExit] = React.useState(false), [tourOpen, setTourOpen] = React.useState(false);
  const exitAction=React.useRef<(()=>void)|null>(null),exitFocus=React.useRef<HTMLElement|null>(null),navigationAllowed=React.useRef(false);
  const [practiceProtected,setPracticeProtected]=React.useState(false);
  const [retentionUnsafe,setRetentionUnsafe]=React.useState(false);
  const [standalonePractice, setStandalonePractice] = React.useState(initialTab === 'practice');
  const [checkpointOpen, setCheckpointOpen] = React.useState(false);
  const checkpointHeading = React.useRef<HTMLHeadingElement>(null);
  const checkpointButton = React.useRef<HTMLButtonElement>(null);
  const restoreCheckpointFocus = React.useRef(false);
  const [tab, setTab] = React.useState<'history' | 'practice' | 'project'>(initialTab === 'practice' ? 'history' : initialTab);
  const turnDraft = useTurnDraft(initial, assistance ? '我正在学习“' + initial.lesson.title + '”，请围绕“' + initial.lesson.objective + '”帮我梳理，并用一个新情境检查我的理解。' : '');
  const { question, setQuestion, intent, setIntent, context: related } = turnDraft;
  const [operationBusy, setBusy] = React.useState(false), [notice, setNotice] = React.useState('');
  const [projectDraft, setProjectDraft] = React.useState(initial.projectDraft), [projectSaved, setProjectSaved] = React.useState(false);
  const [hinted, setHinted] = React.useState<string[]>(initial.hintedQuestionIds ?? []), [questionIndex, setQuestionIndex] = React.useState(() => classroomPracticeSummary(initial.lesson.questions, initial.answers).nextQuestionIndex);
  const [audioState, setAudioState] = React.useState(''), [listening, setListening] = React.useState(false);
  const serverVoice = useServerTranscription();
  const questionInput = React.useRef<HTMLTextAreaElement>(null);
  const [narrationFailed, setNarrationFailed] = React.useState(false);
  const [readingReply, setReadingReply] = React.useState(''), [award, setAward] = React.useState(false);
  const [replySubtitle, setReplySubtitle] = React.useState('');
  const [checkSource,setCheckSource]=React.useState('');
  const [replyReadingMode,setReplyReadingMode]=React.useState<'audio'|'text'>('audio');
  const [replyUnit,setReplyUnit]=React.useState<{messageId:string;unitId:string|null}|null>(null),[expandedReply,setExpandedReply]=React.useState('');
  const replyAudio = React.useRef<{ abort: AbortController; audio: HTMLAudioElement | null; url: string } | null>(null);
  const recognition = React.useRef<SpeechRecognitionSession | null>(null), [showChat, setShowChat] = React.useState(initialTab !== 'practice');
  const practiceAssistantButton = React.useRef<HTMLButtonElement | null>(null);
  React.useLayoutEffect(() => {
    if (checkpointOpen && tab === 'practice' && showChat) checkpointHeading.current?.focus();
    if (restoreCheckpointFocus.current && !checkpointOpen && mobile === 'board') {
      restoreCheckpointFocus.current = false;
      checkpointButton.current?.focus();
    }
  }, [checkpointOpen, tab, showChat, mobile]);
  const [practiceNarrow, setPracticeNarrow] = React.useState(false);
  React.useEffect(() => {
    const query = window.matchMedia('(max-width:1000px)'), update = () => setPracticeNarrow(query.matches);
    update(); query.addEventListener('change', update); return () => query.removeEventListener('change', update);
  }, []);
  function closePracticeAssistant() { cancelVoice(); setShowChat(false); if (standalonePractice) requestAnimationFrame(() => practiceAssistantButton.current?.focus()); }
  const platform = useXiaojiuModels();
  const teaching = useTeachingConnection(session.ownerUserId, session.studentId ? 'linked-classroom' : 'classroom', platform);
  const { catalog, modelId, setModelId } = teaching;
  const linkedTeaching = teaching.selected && Boolean(session.studentId);
  // A prefilled lesson title, hint or practice prompt must never become an adult's own question.
  const [typedQuestion, setTypedQuestion] = React.useState('');
  const shownQuestion = linkedTeaching && typedQuestion !== question ? '' : question;
  const progress = useClassroomProgress(initial, value => {
    setSession(value);
    if (value.hintedQuestionIds?.length) setHinted(items => [...new Set([...items, ...value.hintedQuestionIds!])]);
  }, pause);
  const { row, queue: revisionQueue, receive, save } = progress;
  const cloudAudio = React.useRef<HTMLAudioElement | null>(null), cache = React.useRef(new Map<string, Blob>());
  const pausedAt = React.useRef<{unit:string;offset:ClassroomPlaybackAnchor} | null>(null);
  const resumeAt = React.useRef<{unit:string;offset:ClassroomPlaybackAnchor} | null>(null);
  function playbackUnit() {
    const step = session.lesson.steps[session.cursor];
    const unit = classroomStepUnits(session,step)[session.sentenceCursor??0];
    return unit && JSON.stringify([session.contentFingerprint,session.presentation?.version,step.id,unit.id,voice]);
  }
  function readPlayback(): ClassroomPlaybackAnchor | undefined {
    const unit = playbackUnit();
    if (!unit) return;
    const audio = cloudAudio.current;
    if (audio && !audio.ended && Number.isFinite(audio.duration) && audio.duration>0 && audio.duration<3600 && audio.currentTime>0) {
      return {kind:'audio',durationMs:Math.round(audio.duration*1000),
        elapsedMs:Math.round(Math.min(audio.currentTime,audio.duration)*1000)};
    }
    if (pausedAt.current?.unit===unit) return pausedAt.current.offset;
  }
  const timeline = React.useMemo(()=>lessonTimeline(session),[session]);
  const playEpoch=React.useRef(0),narrationAbort=React.useRef<AbortController|null>(null);
  const historyElement = React.useRef<HTMLDivElement | null>(null), following = React.useRef(true);
  const tourLayout = React.useRef<{ mobile: 'board'|'chat'; showChat: boolean; trigger: HTMLElement | null } | null>(null);
  const speedRef = React.useRef(speed), voiceRef = React.useRef(voice), mutedRef = React.useRef(muted), mounted = React.useRef(true);
  speedRef.current = speed; voiceRef.current = voice; mutedRef.current = muted;
  const lesson = session.lesson, current = lesson.steps[session.cursor], pageCount = Math.max(1, Math.ceil(session.revealed / 3));
  const visuals=useClassroomVisuals(session.id),[visualOpen,setVisualOpen]=React.useState(false);
  const [printBusy,setPrintBusy]=React.useState(false),printOperation=React.useRef<AbortController|null>(null);
  const captions=useCaptionUpgrade({session,visible:settings,getSession:()=>row.current,
    beforeChange:async()=>{pause();await revisionQueue.current;},
    onSession:value=>{cache.current.clear();return receive(value);},onNotice:setNotice,onClose:()=>setSettings(false)});
  const turns = useClassroomTurns({ session, onSession: receive, onNotice: setNotice,
    authorize: teaching.authorize, verifyProjectModel: teaching.verifyProjectModel });
  const practiceDraft = usePracticeDraft(session, receive);
  React.useEffect(() => {
    // A lost receipt can be recovered by the existing turn poll after a reload.
    const accepted = turns.turn;
    if (!accepted || accepted.requestKey !== turnDraft.requestKey) return;
    turnDraft.submitted(undefined);
    if (question.trim() !== accepted.message.trim()) return;
    setQuestion(''); turnDraft.setContext({});
  }, [turns.turn?.requestKey, turnDraft.requestKey]);
  const [previousCount, setPreviousCount] = React.useState(0);
  const previousBlocked = operationBusy || captions.busy || turns.working || turns.active || practiceDraft.working || progress.blocked;
  const busy = previousBlocked || previousCount > 0;
  const unprotectedPractice=Boolean(practiceDraft.storageNotice&&(Object.values(practiceDraft.choices).some(value=>value.length)||practiceDraft.pending||practiceDraft.rejected));
  React.useEffect(()=>{setPracticeProtected(false);navigationAllowed.current=false;},[practiceDraft.choices,practiceDraft.pending,practiceDraft.rejected,projectDraft]);
  React.useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!navigationAllowed.current && (progress.unsettled() || projectDraft !== session.projectDraft || unprotectedPractice && !practiceProtected)) {
        event.preventDefault(); event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [progress, projectDraft, session.projectDraft, unprotectedPractice, practiceProtected]);
  function requestExit(proceed?:()=>void){pause();exitAction.current=proceed??null;exitFocus.current=window.matchMedia('(max-width:1000px)').matches?document.querySelector<HTMLElement>('.ws-reference-trigger'):document.activeElement as HTMLElement|null;setExit(true);}
  const leaving = React.useRef(false);
  function cancelExit(){if (!leaving.current) { exitAction.current=null;setExit(false); }}
  function openAnother(...args: Parameters<typeof onNext>) {
    pause();
    if (progress.unsettled() || projectDraft !== session.projectDraft || unprotectedPractice && !practiceProtected || retentionUnsafe) {
      requestExit(() => onNext(...args));
    } else onNext(...args);
  }
  async function saveAndLeave() {
    if (busy || leaving.current) return;
    leaving.current = true;
    setBusy(true);
    try {
      await revisionQueue.current;
      if (row.current.projectDraft !== projectDraft) await save({ projectDraft });
      if (!mounted.current || progress.unsettled()) return;
      navigationAllowed.current = true;
      const target = exitAction.current;
      exitAction.current = null;
      if (target) target(); else onClose();
    } catch {
      setExit(false);
    } finally {
      leaving.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const other = progress.remote;
  const localDraftChanged = projectDraft !== row.current.projectDraft;
  const draftsConflict = other && localDraftChanged && other.projectDraft !== row.current.projectDraft && other.projectDraft !== projectDraft;
  function adoptProgress() {
    if (!other || !progress.adopt()) return;
    if (draftsConflict) {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([projectDraft], { type: 'text/plain;charset=utf-8' }));
      link.download = '我的项目草稿.txt';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1500);
    }
    if (!localDraftChanged || draftsConflict) setProjectDraft(other.projectDraft);
    setProjectSaved(false); setPage(Math.floor(other.cursor / 3)); setNotice(''); cache.current.clear();
  }
  async function retryProgress() {
    setNotice('');
    await progress.retry();
    if (mounted.current && !progress.unsettled()) setPage(Math.floor(row.current.cursor / 3));
  }
  function recovery() {
    return <div className="cl-progress-recovery" role="alert">
      <span>{progress.label}。{other ? '其他页面已保存到第 ' + (other.cursor + 1) + ' 步第 ' + ((other.sentenceCursor ?? 0) + 1) +
        ' 句。载入会替换当前断点。' : '已暂停讲解，本页保留当前位置。'}</span>
      {other ? <button onClick={adoptProgress}>{draftsConflict ? '下载本机草稿并载入已保存版本' : '载入已保存断点'}</button> :
        <button disabled={progress.state === 'checking'} onClick={() => void retryProgress()}>
          {progress.state === 'conflict' ? '核对最新断点' : '重试同步'}</button>}
    </div>;
  }
  const voicePreview = useVoicePreview({ session, visible: settings, beforePlay: pause, speed, muted });
  const primaryVoices=session.speech.voices.filter(item=>item.classroomPreset),visibleVoices=primaryVoices.length?primaryVoices:session.speech.voices;
  const extraVoices=primaryVoices.length?session.speech.voices.filter(item=>!item.classroomPreset):[];
  const presetNames={warm:'Warm',calm:'Calm',bright:'Bright',gentle:'Gentle',professional:'Professional',lively:'Lively'};
  const canPreview=session.speech.available&&(previewMode==='neutral'&&!!session.speech.preview||session.revealed>session.cursor);
  React.useEffect(()=>{if(!settings)printOperation.current?.abort();},[settings]);
  React.useEffect(()=>()=>printOperation.current?.abort(),[]);
  async function printNotes(){const operation=new AbortController();printOperation.current?.abort();printOperation.current=operation;setPrintBusy(true);try{
    const root=document.querySelector<HTMLElement>('.cl-print-notes');if(!root)throw new Error('打印笔记尚未就绪');
    const ids=visuals.rows.filter(row=>row.selected&&lesson.steps.slice(0,session.revealed).some(step=>step.id===row.stepId)).map(row=>row.id);
    await waitForVisualPrint(root,ids,operation.signal);if(operation.signal.aborted)return;printOperation.current=null;setSettings(false);window.print();
  }catch(error){if((error as Error).name!=='AbortError')setNotice((error as Error).message);}finally{if(printOperation.current===operation)printOperation.current=null;if(mounted.current)setPrintBusy(false);}}
  React.useEffect(() => {
    mounted.current = true;
    try {
      const preferences = JSON.parse(localStorage.getItem('studyagent.classroom.preferences') ?? '{}');
      if ([0.5, 0.75, 1, 1.25, 1.5, 2].includes(preferences.speed)) setSpeed(preferences.speed);
      if (typeof preferences.dots === 'boolean') setDots(preferences.dots);
      if (typeof preferences.handwriting === 'boolean') setHandwriting(preferences.handwriting);
      if (initial.speech.voices.some(voice => voice.id === preferences.voice)) setVoice(preferences.voice);
      if (!standalonePractice && !localStorage.getItem('studyagent.classroom.tour')) openTour();
    } catch { /* Optional UI preferences never prevent a lesson. */ }
    setPage(Math.max(0, Math.floor(initial.cursor / 3)));
    return () => {
      mounted.current = false;
      cancelVoice();
      replyAudio.current?.abort.abort();
      releaseClassroomAudio(replyAudio.current?.audio ?? null);
      if (replyAudio.current?.url) URL.revokeObjectURL(replyAudio.current.url);
    };
  }, [initial]);
  React.useEffect(() => {
    try { localStorage.setItem('studyagent.classroom.preferences', JSON.stringify({ speed, voice, dots, handwriting })); } catch { /* Optional. */ }
    if (cloudAudio.current) cloudAudio.current.playbackRate = speed;
    if (replyAudio.current?.audio) replyAudio.current.audio.playbackRate = speed;
  }, [speed, voice, dots, handwriting]);
  React.useLayoutEffect(() => {
    if (following.current && historyElement.current) historyElement.current.scrollTop = historyElement.current.scrollHeight;
  }, [session.revealed, session.messages.length, session.cursor, session.sentenceCursor, playing, turns.turn?.status, notice, mobile, chatWidth]);
  React.useLayoutEffect(() => {
    const history = historyElement.current;
    if (!history || tab !== 'history') return;
    // The receipt and input can resize the transcript without a window resize.
    const observer = new ResizeObserver(() => {
      if (following.current && history.clientHeight) history.scrollTop = history.scrollHeight;
    });
    observer.observe(history);
    return () => observer.disconnect();
  }, [showChat, tab]);
  React.useLayoutEffect(() => {
    if (!boardLocation || boardLocation.page !== page) return;
    const target = document.getElementById('board-' + boardLocation.id);
    if (!target) return;
    const anchor = boardLocation.anchor;
    const item = anchor?.blockId && Array.from(target.querySelectorAll<HTMLElement>('[data-board-block]')).find(element =>
      element.dataset.boardBlock === anchor.blockId && (anchor.itemIndex === undefined || element.dataset.boardItem === String(anchor.itemIndex)));
    if (item) {
      item.dataset.boardLocated = 'true';
      item.scrollIntoView({ block:'center', inline:'nearest', behavior:'instant' });
    } else target.scrollIntoView({block:'start',behavior:'instant'});
    setBoardLocation(null);
  }, [boardLocation, page, mobile, session.messages]);
  React.useLayoutEffect(() => {
    if (boardLocation) return;
    const item = boardScroll.current?.querySelector<HTMLElement>('[data-board-located]');
    if (!item) return;
    const clear = () => { delete item.dataset.boardLocated; };
    const timeout = setTimeout(clear, 2500);
    return () => { clearTimeout(timeout); clear(); };
  }, [boardLocation, page, playing]);
  React.useLayoutEffect(() => {
    if (!replyUnit?.unitId || expandedReply === replyUnit.messageId) return;
    const section = document.getElementById('board-' + replyUnit.messageId);
    section?.querySelector('[data-board-active]')?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  }, [replyUnit, expandedReply, page, mobile]);
  React.useEffect(() => {
    if (explicitBoard.current || page !== Math.floor(session.cursor / 3) || session.revealed <= session.cursor || standalonePractice) return;
    const frame = requestAnimationFrame(() => {
      if (explicitBoard.current) return;
      const section = document.getElementById('board-' + session.lesson.steps[session.cursor].id);
      const target = playing ? section?.querySelector('[data-board-active]') ?? section?.lastElementChild : section;
      target?.scrollIntoView({ block: playing ? 'nearest' : 'start', inline: 'nearest', behavior:'instant' });
    });
    return () => cancelAnimationFrame(frame);
  }, [session.cursor, session.revealed, session.sentenceCursor, page, standalonePractice]);
  React.useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      if (event.key === 'Escape') { pause(); setSettings(false); cancelExit(); }
    }
    window.addEventListener('keydown', keyboard); return () => window.removeEventListener('keydown', keyboard);
  }, []);
  React.useEffect(() => {
    if (!playing) return;
    setNarrationFailed(false);
    let cancelled = false, preparationTimedOut = false, audio: HTMLAudioElement | null = null, url = '';
    const abort = new AbortController(),epoch=++playEpoch.current;
    narrationAbort.current=abort;const stopped=()=>cancelled||epoch!==playEpoch.current;
    async function play() {
      await revisionQueue.current;
      if (stopped()) return;
      const index = row.current.cursor, step = row.current.lesson.steps[index];
      if (row.current.revealed <= index) await save({ revealed: index + 1 });
      if (stopped()) return;
      setPage(Math.floor(index / 3));
      const units=classroomStepUnits(row.current,step),sentences=units.map(unit=>unit.text),version=row.current.presentation?.version,startSentence = row.current.sentenceCursor ?? 0;
      const pending = new Map<string, Promise<Blob>>();
      function loadSentence(sentenceIndex: number): Promise<Blob> {
        const captured = row.current, selectedVoice = voiceRef.current;
        const key = JSON.stringify([captured.ownerUserId, captured.id, captured.contentFingerprint, step.id, version ?? 'legacy-v1', units[sentenceIndex].id, selectedVoice]);
        const cached = cache.current.get(key); if (cached) return Promise.resolve(cached);
        if (!pending.has(key)) pending.set(key, (async () => {
          const preparation = new AbortController(), signal = AbortSignal.any([abort.signal, preparation.signal]), timeout = setTimeout(() => preparation.abort(), 45000);
          try {
            const response = await fetch(apiBaseUrl + '/api/learning/classroom/sessions/' + captured.id + '/narration/' + encodeURIComponent(step.id), {
              method: 'POST', credentials: 'include', signal, headers: { 'Content-Type': 'application/json', 'X-Study-Actor': captured.ownerUserId, ...(getAuthToken()?{Authorization:'Bearer '+getAuthToken()}:{}) },
              body: JSON.stringify({ voice: selectedVoice || undefined, sentenceIndex,...(version?{presentationVersion:version,unitId:units[sentenceIndex].id}:{}) }) });
            const blob = await readClassroomAudio(response, signal);
            if (!stopped()) { cache.current.set(key, blob); while (cache.current.size > 4) cache.current.delete(cache.current.keys().next().value!); }
            return blob;
          } catch (error) { if (preparation.signal.aborted && !abort.signal.aborted) throw Error('声音准备超时，可以重试或文字继续。'); throw error; }
          finally { clearTimeout(timeout); }
        })());
        return pending.get(key)!;
      }
      for (let sentenceIndex = startSentence; sentenceIndex < sentences.length; sentenceIndex++) {
      if (stopped()) return;
      if (!mutedRef.current && row.current.speech.available) {
        const deadline = setTimeout(() => { preparationTimedOut = true; abort.abort(); }, 45000);
        try {
        setAudioState('正在准备声音…');
        const blob = await loadSentence(sentenceIndex);
        if (stopped()) return;
        // Prefetch one sentence, while display still waits for the current audio to end.
        if (!mutedRef.current && sentenceIndex + 1 < sentences.length) void loadSentence(sentenceIndex + 1).catch(() => undefined);
        url = URL.createObjectURL(blob); audio = new Audio(url); cloudAudio.current = audio; audio.playbackRate = speedRef.current;
        audio.muted = mutedRef.current;
        const resume = resumeAt.current, player = audio;
        resumeAt.current = null;
        pausedAt.current = null;
        if (resume?.unit===units[sentenceIndex].id && resume.offset.kind==='audio') {
          const {durationMs,elapsedMs} = resume.offset;
          // Another voice can have different timing. Never seek across unlike tracks.
          player.addEventListener('loadedmetadata',()=>{
            if (!stopped() && Math.abs(player.duration*1000-durationMs)<50 && elapsedMs<durationMs-100)
              player.currentTime = elapsedMs/1000;
          },{once:true});
        }
        progress.showSentence(sentenceIndex);
        if (stopped()) return;
        setAudioState('老师正在讲解');
        await playClassroomAudio(audio, abort.signal, { onStarted: () => clearTimeout(deadline) });
        if (url) URL.revokeObjectURL(url); url = ''; audio = null; cloudAudio.current = null;
        } finally { clearTimeout(deadline); }
      } else {
        progress.showSentence(sentenceIndex);
        if (stopped()) return;
        setAudioState('正在讲解');
        await waitForReplyReading(classroomReadingMs(sentences[sentenceIndex],version) / speedRef.current, abort.signal);
      }
      }
      await revisionQueue.current;
      if (stopped()) return;
      if (step.phase === 'check' && !classroomPracticeSummary(row.current.lesson.questions, row.current.answers).complete &&
          row.current.lesson.questions.length) {
        openCheckpoint();
        return;
      }
      if (index === row.current.lesson.steps.length - 1) {
        await save({ completed: true, revealed: row.current.lesson.steps.length });
        if (!stopped()) { setPlaying(false); setAward(true); setNotice('本节讲解已读。接下来用新情境练习，再决定需要回看哪一段。'); }
      } else await save({ cursor: index + 1 });
    }
    void play().catch(error => { if (!stopped()) { setNotice(preparationTimedOut ? '声音准备超时，可以重试或文字继续。' : error.message); setNarrationFailed(true); setPlaying(false); } });
    return () => { cancelled = true; abort.abort(); if(narrationAbort.current===abort)narrationAbort.current=null; releaseClassroomAudio(audio); if (cloudAudio.current === audio) cloudAudio.current = null; if (url) URL.revokeObjectURL(url); setAudioState(''); };
    // Mute affects the active element immediately. A step change waits for the last
    // sentence receipt. Pausing cancels audio preparation, never the pending save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, session.cursor]);
  function toggleMute() {
    const next = !mutedRef.current;
    mutedRef.current = next;
    if (cloudAudio.current) cloudAudio.current.muted = next;
    if (replyAudio.current?.audio) replyAudio.current.audio.muted = next;
    setMuted(next);
  }
  function cancelVoice() {
    const listener = recognition.current;
    recognition.current = null;
    const cancelled = serverVoice.cancel();
    if (listener) {
      try { listener.abort(); } catch { /* Already ended. Late results are ignored by identity. */ }
    }
    if (mounted.current && (listener || cancelled)) {
      setListening(false);
      setNotice('语音提问已取消，可以继续讲解。');
    }
  }
  function pause() {
    const offset = readPlayback();
    const unit = playbackUnit();
    if (unit && offset) pausedAt.current = {unit,offset};
    else pausedAt.current = null;
    resumeAt.current = null;
    explicitBoard.current=false;setBoardLocation(null);playEpoch.current++;narrationAbort.current?.abort();cloudAudio.current?.pause();setPlaying(false); cancelVoice();
    replyAudio.current?.abort.abort(); releaseClassroomAudio(replyAudio.current?.audio ?? null); if (replyAudio.current?.url) URL.revokeObjectURL(replyAudio.current.url); replyAudio.current = null; setReadingReply(''); setReplySubtitle(''); setReplyUnit(null); }
  function openCheckpoint() {
    pause();
    const { lesson, answers } = row.current;
    const pendingIndex = lesson.questions.findIndex(question => question.id === practiceDraft.pending?.questionId);
    setQuestionIndex(pendingIndex >= 0 ? pendingIndex : classroomPracticeSummary(lesson.questions, answers).nextQuestionIndex);
    setCheckpointOpen(true);
    setTab('practice');
    setShowChat(true);
    setMobile('chat');
  }
  function returnFromCheckpoint() {
    restoreCheckpointFocus.current = true;
    setCheckpointOpen(false);
    setTab('history');
    setMobile('board');
  }
  function locateBoard(id:string, targetPage:number, anchor?:BoardTarget) {
    explicitBoard.current=true;setPage(targetPage);setMobile('board');setBoardLocation({id,page:targetPage,anchor});
  }
  function turnBoardPage(targetPage: number) {
    pause();
    const step = lesson.steps[targetPage * 3];
    if (step) locateBoard(step.id, targetPage);
  }
  async function selectBoard(id:string,targetPage:number,anchor?:BoardTarget) {
    pause();const epoch=playEpoch.current;
    await revisionQueue.current.catch(()=>undefined);
    if (!mounted.current || epoch!==playEpoch.current) return;
    locateBoard(id,targetPage,anchor);
  }
  async function readReply(messageId: string, mode: 'audio'|'text' = 'audio') {
    voicePreview.stop(); if (mode === 'audio' && mutedRef.current) { setNotice('当前已静音，请先取消静音，或按句阅读回答。'); return; }
    pause(); const operation = { abort: new AbortController(), audio: null as HTMLAudioElement | null, url: '' }; replyAudio.current = operation;
    setReadingReply(messageId); setExpandedReply(''); setReplyReadingMode(mode);
    try {
      // A pending navigation save also selects its destination page. Let that finish
      // before locating the reply, so its late page change cannot hide the reader.
      await revisionQueue.current.catch(() => undefined);
      if (operation.abort.signal.aborted) return;
      const message = row.current.messages.find(item => item.id === messageId);
      if (!message) throw new Error('回答记录不存在，请重新读取课堂');
      if ((message.modelId === teachingProject || message.modelName === teachingProjectName) && mode === 'audio') throw Error('小九项目回答仅支持按句阅读。');
      const units = classroomReplyUnits(message);
      setReplyUnit({messageId,unitId:null});
      if (message.board) locateBoard(messageId,message.board.page);
      for (let sentenceIndex = 0; sentenceIndex < units.length; sentenceIndex++) {
        if (operation.abort.signal.aborted) return;
        const unit = units[sentenceIndex];
        if (mode === 'text' || mutedRef.current) {
          setReplySubtitle(unit.text); setReplyUnit({messageId,unitId:unit.id});
          await waitForReplyReading(classroomReadingMs(unit.text, message.speech?.version ?? 'legacy-v1') / speedRef.current, operation.abort.signal);
        } else {
          const preparing = new AbortController(), signal = AbortSignal.any([operation.abort.signal, preparing.signal]), timeout = setTimeout(() => preparing.abort(), 45000); let blob: Blob;
          try {
            const response = await fetch(apiBaseUrl + '/api/learning/classroom/sessions/' + row.current.id + '/narration/' + encodeURIComponent(messageId), {
              method: 'POST', credentials: 'include', signal, headers: { 'Content-Type': 'application/json', 'X-Study-Actor': row.current.ownerUserId, ...(getAuthToken()?{Authorization:'Bearer '+getAuthToken()}:{}) },
              body: JSON.stringify({ voice: voiceRef.current || undefined, sentenceIndex, ...(message.speech?{presentationVersion:message.speech.version,unitId:unit.id}:{}) }) });
            blob = await readClassroomAudio(response, signal);
          if (operation.abort.signal.aborted) return;
          operation.url = URL.createObjectURL(blob); operation.audio = new Audio(operation.url); operation.audio.playbackRate = speedRef.current;
          operation.audio.muted = mutedRef.current;
          setReplySubtitle(unit.text); setReplyUnit({messageId,unitId:unit.id});
          await playReplyAudio(operation.audio, signal, { onStarted: () => clearTimeout(timeout) });
          URL.revokeObjectURL(operation.url); operation.url = ''; operation.audio = null;
          } catch (error) { if (preparing.signal.aborted && !operation.abort.signal.aborted) throw Error('回答声音准备超时，可以按句阅读文字。'); throw error; } finally { clearTimeout(timeout); }
        }
      }
    } catch (error) { if (!operation.abort.signal.aborted) setNotice((error as Error).message); }
    finally {
      releaseClassroomAudio(operation.audio); if (operation.url) URL.revokeObjectURL(operation.url);
      if (replyAudio.current === operation) { replyAudio.current = null; setReadingReply(''); setReplySubtitle(''); setReplyUnit(null); }
    }
  }
  async function advance() {
    if (busy) return;
    pause(); setBusy(true);
    try {
      await revisionQueue.current;
      if (!mounted.current) return;
      const value = row.current, last = value.cursor >= lesson.steps.length - 1;
      const revealed = Math.max(value.revealed, value.cursor + 1), cursor = last ? value.cursor : value.cursor + 1;
      await save({ cursor, sentenceCursor: classroomStepUnits(value,lesson.steps[cursor]).length - 1,
        revealed: Math.max(revealed, cursor + 1), ...(last ? { completed: true } : {}) });
      setPage(Math.floor(cursor / 3));
      if (last && value.status !== 'completed') setAward(true);
    } catch (error) { setNotice((error as Error).message); } finally { setBusy(false); }
  }
  function capturePlayback() { turnDraft.playback(row.current, readPlayback()); }
  function discuss(context: TurnContext, text = '') {
    if (busy || teaching.selected || turns.uncertain) return;
    capturePlayback(); pause();
    if (question.trim() && text && text !== question && !window.confirm('要用本题追问替换当前未发送的文字吗？')) return;
    turnDraft.setContext(context);
    if (text) { setQuestion(text); setTypedQuestion(''); }
    setIntent('question'); setShowChat(true); setTab('history'); setMobile('chat');
    requestAnimationFrame(() => questionInput.current?.focus());
  }
  async function ask(event: React.FormEvent) { event.preventDefault(); await askQuestion(shownQuestion); }
  async function askQuestion(text: string) {
    if (related.scratchVersionId && teaching.selected) {
      setNotice('演算稿关联不能随教学项目发送，请先切回课堂模型。'); return;
    }
    if (!text.trim() || busy || !turns.loaded || turns.uncertain || !teaching.canSend) return;
    capturePlayback(); pause(); following.current = true; setBusy(true); setNotice('');
    try {
      await revisionQueue.current;
      if (row.current.revealed <= row.current.cursor) await save({ revealed: row.current.cursor + 1 });
      const latest = row.current, step = latest.lesson.steps[latest.cursor], unit = classroomStepUnits(latest, step)[latest.sentenceCursor ?? 0];
      const previous = turns.editing;
      // The local classroom needs the question ID to record help. Only the typed text reaches a linked project.
      const context: TurnContext = teaching.selected ? {} : related;
      const command = { message: text.trim(), modelId, intent: linkedTeaching ? 'question' as const : intent,
        desktopModelId: teaching.desktopModelId,
        ...(standalonePractice && questionItem && !context.replyToMessageId ? { questionId: questionItem.id } : {}),
        ...context, playback: turnDraft.playback(latest),
        contentFingerprint: latest.contentFingerprint, stepId: step.id, sentenceCursor: latest.sentenceCursor ?? 0,
        presentationVersion: latest.presentation!.version, unitId: unit.id };
      const same = previous && Object.entries(command).every(([key,value]) =>
        key === 'playback' ? JSON.stringify(previous.playback) === JSON.stringify(value) : previous[key as keyof typeof previous] === value) &&
        previous.questionId === command.questionId && previous.replyToMessageId === command.replyToMessageId && previous.practiceFocus === command.practiceFocus &&
        previous.scratchVersionId === command.scratchVersionId;
      const requestKey = same ? previous.requestKey : crypto.randomUUID();
      if (question.trim() === text.trim()) turnDraft.submitted(requestKey);
      const value = await turns.send({ ...command, requestKey });
      if (value) {
        if (!question.trim() || question.trim() === text.trim()) {
          turnDraft.setContext({});
          setQuestion(current => current.trim() === text.trim() ? '' : current);
        }
        setTab('history'); setMobile('chat');
      }
    } catch (error) { setNotice((error as Error).message); } finally { setBusy(false); }
  }
  async function returnToTurn(turn: ClassroomTurnView) {
    pause(); setBusy(true);
    try {
      await revisionQueue.current;
      const latest = row.current;
      if (latest.contentFingerprint !== turn.position.contentFingerprint || (latest.presentation?.version??'legacy-v1') !== turn.position.presentationVersion ||
        classroomStepUnits(latest, latest.lesson.steps[turn.position.cursor])[turn.position.sentenceCursor]?.id !== turn.position.unitId)
        throw new Error('原字幕版本已变化，请在当前课堂选择继续位置。');
      await save({ cursor: turn.position.cursor, sentenceCursor: turn.position.sentenceCursor });
      resumeAt.current = turn.position.playback ? {unit:turn.position.unitId,offset:turn.position.playback} : null;
      setPage(Math.floor(turn.position.cursor / 3)); setTab('history'); setStandalonePractice(false); setPlaying(true);
    } catch (error) { setNotice((error as Error).message); } finally { setBusy(false); }
  }
  async function answer(disposition?: 'skip' | 'dont_know', recover = false) {
    const item = lesson.questions[questionIndex]; if (!item || busy) return;
    pause(); setBusy(true); setNotice('');
    try {
      await revisionQueue.current;
      if (mounted.current) await practiceDraft.submit(recover ? undefined : item.id, disposition);
    } catch (error) { if (mounted.current) setNotice((error as Error).message); } finally { if (mounted.current) setBusy(false); }
  }
  async function correct(questionId:string,selectedIndices:number[],previousCount:number,requestKey:string) {
    if(busy) return;
    pause(); setBusy(true); setNotice('');
    try {
      await revisionQueue.current;
      if(!mounted.current) return;
      const updated=await apiRequest<ClassroomSessionView>('/learning/classroom/sessions/'+row.current.id+'/corrections',{
        method:'POST',body:JSON.stringify({questionId,selectedIndices,previousCount,requestKey})
      });
      if(mounted.current) receive(updated);
    } catch(error) { if(mounted.current) setNotice((error as Error).message); }
    finally { if(mounted.current) setBusy(false); }
  }
  async function hint(questionId: string, level: number) {
    if (busy) return;
    pause(); setBusy(true); setNotice('');
    try {
      await revisionQueue.current;
      receive(await apiRequest<ClassroomSessionView>('/learning/classroom/sessions/' + row.current.id + '/hints', {
        method: 'POST', body: JSON.stringify({ questionId, level, requestKey: crypto.randomUUID() }) }));
    } catch (error) { setNotice((error as Error).message); } finally { setBusy(false); }
  }
  // 232 §5.2 voice barge-in: speaking stops narration at once; the recogniser stays alive and the spoken question is sent
  // without another click. When the server recogniser is enabled it records one question (click again to finish) and
  // sends it once; otherwise browser recognition; when neither is available the text box is the fallback.
  function microphone() {
    if (listening) {
      if (recognition.current) {
        try { recognition.current.stop(); } catch { cancelVoice(); }
      } else if (!serverVoice.stop()) cancelVoice();
      return;
    }
    if (busy || !turns.loaded || turns.uncertain) return;
    capturePlayback(); pause(); voicePreview.stop();
    function fallback(message: string) {
      if (!mounted.current) return;
      setListening(false); setNotice(message);
      questionInput.current?.focus();
    }
    function submit(spoken: string) {
      if (!mounted.current) return;
      if (!spoken.trim()) return fallback('没有听清，可以直接输入问题。');
      setListening(false);
      // A spoken question does not replace an unfinished typed question.
      if (!shownQuestion.trim()) { setTypedQuestion(spoken); setQuestion(spoken); }
      void askQuestion(spoken);
    }
    if (serverVoice.available) {
      setListening(true); setNotice('正在等待麦克风权限，讲解已暂停。按 Esc 可取消。');
      void serverVoice.start({
        onRecording: () => setNotice('正在录音提问，讲解已暂停。再点一次结束，识别后' + (teaching.selected ? '请确认发送到小九' : '自动发送') + '。最长 ' + serverVoice.maxSeconds + ' 秒，录音不保存。'),
        onTranscribing: () => setNotice('正在转写，识别后' + (teaching.selected ? '请确认发送到小九' : '自动发送') + '。按 Esc 可取消提问。'),
        onText: submit, onError: fallback,
      });
      return;
    }
    const host = window as unknown as { SpeechRecognition?: new () => SpeechRecognitionSession; webkitSpeechRecognition?: new () => SpeechRecognitionSession };
    const Constructor = host.SpeechRecognition ?? host.webkitSpeechRecognition;
    if (!Constructor) return fallback('当前浏览器不支持语音转写，请直接输入问题。');
    const denied = '没有获得麦克风权限，可以直接输入问题。';
    const unavailable = '语音输入未完成，可以直接输入问题。';
    try {
      const listener = new Constructor(); recognition.current = listener;
      listener.lang = 'zh-CN'; listener.interimResults = false; listener.continuous = false;
      listener.onresult = event => {
        if (recognition.current !== listener) return;
        recognition.current = null;
        submit(Array.from(event.results).map(result => result[0]?.transcript ?? '').join(''));
      };
      listener.onerror = event => {
        if (recognition.current !== listener) return;
        recognition.current = null;
        fallback(['not-allowed', 'service-not-allowed'].includes(event.error) ? denied : unavailable);
      };
      listener.onend = () => {
        if (recognition.current !== listener) return;
        recognition.current = null;
        fallback('没有听清，可以直接输入问题。');
      };
      setListening(true); setNotice('正在听你提问，讲解已暂停。');
      listener.start();
    } catch (error) {
      recognition.current = null;
      fallback((error as Error)?.name === 'NotAllowedError' ? denied : unavailable);
    }
  }
  const noteMessages = session.studentId ? session.messages.filter(message =>
    message.modelId !== teachingProject && message.modelName !== teachingProjectName) : session.messages;
  async function exportNotes(format: 'auto'|'markdown' = 'auto') {
    const source = ['# ' + lesson.title, '\n' + lesson.objective, ...lesson.steps.slice(0, session.revealed).map(step => '\n## ' + step.title + '\n\n' + step.blocks.filter(block => block.kind !== 'heading').map(block => block.items?.map(point => '- ' + point).join('\n') ?? (block.table ? [block.table.headers.join(' | '), ...block.table.rows.map(cells => cells.join(' | '))].join('\n') : block.image ? '![' + block.image.alt + '](' + block.image.src + ')' : block.math ? block.text + '\n\n' + classroomMathMarkdown(block.math) : block.experiment ? [block.text + '（模型演示）', block.experiment.prediction.question, block.experiment.observation, block.experiment.explanation, block.experiment.limitation].join('\n\n') : block.text)).join('\n\n')),
      ...(session.materialNotice || lesson.generatedNotice ? ['\n' + (session.materialNotice ?? lesson.generatedNotice)] : []),
      ...(lesson.sourceReferences?.map(reference => '\n## 本课来源\n' + reference.title + '\n' + (reference.locator ?? `来源 ${reference.page}`) + '\n' + reference.quote + '\n' + reference.href) ?? []),
      '\n## 课堂插问', ...noteMessages.map(message => '\n**' + (message.role === 'user' ? '我' : '老师') + '** ' + message.content +
        (message.board ? '\n\n' + replyBoardMarkdown(message.board) : '')),
      '\n## 项目草稿\n' + projectDraft, '\n学习记录仅表示接触和本次课堂题目表现，不代表经过校准的能力掌握。'].join('\n');
    const selectedVisuals=visuals.rows.filter(row=>row.selected&&lesson.steps.slice(0,session.revealed).some(step=>step.id===row.stepId));
    const richBoards=noteMessages.filter(message=>message.board?.table||message.board?.formulas?.length);
    if(format!=='markdown'&&(selectedVisuals.length||richBoards.length)){try{await downloadVisualNotes(source,lesson.title,selectedVisuals,richBoards);}catch(error){setNotice((error as Error).message);}return;}
    const url = URL.createObjectURL(new Blob([source], { type: 'text/markdown;charset=utf-8' })), anchor = document.createElement('a');
    anchor.href = url; anchor.download = lesson.title + '.md'; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function openTour() {
    pause(); voicePreview.stop();
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    tourLayout.current = { mobile, showChat, trigger: trigger?.closest('.cl-settings') ? document.querySelector<HTMLElement>('[data-classroom-tour="settings"]') : trigger };
    setSettings(false); setTourOpen(true);
  }
  function tourStep(index: number | null) {
    if (index === null) return;
    if (index >= 4) setShowChat(true);
    if (innerWidth <= 700) setMobile(index >= 4 ? 'chat' : 'board');
  }
  function finishTour() {
    pause(); setTourOpen(false);
    const layout = tourLayout.current;
    if (layout) { setMobile(layout.mobile); setShowChat(layout.showChat); requestAnimationFrame(() => { if (layout.trigger?.isConnected) layout.trigger.focus(); }); }
    tourLayout.current = null;
    try { localStorage.setItem('studyagent.classroom.tour', 'done'); } catch { /* Optional. */ }
  }
  const questionItem = lesson.questions[questionIndex], receipt = session.answers.find(answer => answer.questionId === questionItem?.id);
  const nextLesson = lesson.nextLessonId?{id:lesson.nextLessonId}:unit?.lectures.flatMap(lecture => lecture.lessons).find((_, index, list) => list[index - 1]?.id === lesson.id);
  function practice(standalone: boolean) { return <PracticePanel recovery={<div className="cl-choice-recovery" aria-label="作答恢复">
    {(practiceDraft.notice || practiceDraft.storageNotice) && <p role="status">{[practiceDraft.notice, practiceDraft.storageNotice].filter(Boolean).join(' ')}</p>}
    {practiceDraft.pending && <p>第{lesson.questions.findIndex(q => q.id === practiceDraft.pending!.questionId) + 1}题原提交尚待确认。<button disabled={busy} onClick={() => void answer(undefined, true)}>读取并恢复原提交</button></p>}
    {(practiceDraft.pending || practiceDraft.rejected || practiceDraft.storageNotice) && <button onClick={practiceDraft.download}>下载选择与原提交副本</button>}
    {!practiceDraft.pending && !receipt && !!practiceDraft.choices[questionItem?.id]?.length && <button disabled={busy} onClick={() => practiceDraft.clear(questionItem.id)}>清空本题未提交选择</button>}
    </div>} questions={lesson.questions} answers={session.answers} questionIndex={questionIndex}
    selected={practiceDraft.choices} hinted={hinted} hintReceipts={session.hintReceipts} busy={busy || !practiceDraft.ready || !!practiceDraft.pending} standalone={standalone} lessonId={lesson.id} onIndex={setQuestionIndex}
    onSelect={practiceDraft.select}
    onSource={session.sourceCheckId?key=>{pause();setCheckSource(key);}:undefined}
    assessment={lesson.assessment} verificationHref={lesson.verificationHref} contentStatus={session.contentStatus} notice={standalone ? notice : undefined}
    onDismiss={() => setNotice('')} onCurrent={() => openAnother(lesson.id, 'practice', true)} onLearn={id => openAnother(id)}
    scratch={questionItem && <ScratchPanel key={session.id+':'+questionItem.id} session={session}
      questionId={questionItem.id} busy={busy || !!practiceDraft.pending}
      onAsk={teaching.selected || !receipt || receipt.skipped || (receipt.disposition && receipt.disposition!=='answered') ? undefined :
        (text,versionId)=>discuss({questionId:questionItem.id,scratchVersionId:versionId,...(!receipt.correct?{practiceFocus:'reason' as const}:{})},
          '请对照这道题逐行核对我校对过的演算，说明最早出错的一步和理由，给我一个能自己继续的提示。\n'+text)}/>}
    corrections={session.corrections} onCorrect={correct}
    onHint={(id,level) => void hint(id,level)} onAnswer={disposition => void answer(disposition)}
    onDiscuss={teaching.selected ? undefined : (questionId, practiceFocus) => discuss({ questionId, practiceFocus },
      practiceFocus === 'reason' ? '请结合我的第一次选择分析错因，并告诉我下一步该核对什么。' : '请换一个新情境，让我用同样的方法再做一道题。')}
    assistantOpen={showChat} assistantButtonRef={practiceAssistantButton} inactive={standalone && showChat && practiceNarrow}
    onClose={() => requestExit()} onAssistant={() => { if (showChat) closePracticeAssistant(); else { setShowChat(true); setTab('history'); } }}/>; }
  function renderMessage(message: ClassroomChatMessage) {
    return <article className="cl-chat-turn" key={message.id} data-role={message.role}><small>{message.role === 'user' ? '我' : '老师'} · {time(message.at)}</small>
      <p>{message.role === 'assistant' ? <ReplyText text={message.content}/> : message.content}</p>
      {message.modelName && <small>{message.modelName}</small>}
              {message.scratchVersionNumber && <small>依据第 {message.scratchVersionNumber} 版演算文字 · 仅作辅导</small>}
              {message.board && <button className="cl-board-link" onClick={() => void selectBoard(message.id,message.board!.page)}>♧ {message.board.title}</button>}
              {message.role === 'assistant' && message.modelName !== teachingProjectName &&
                <TurnFollowup message={message} session={session} busy={busy} canReply={!teaching.selected && !turns.uncertain}
                  onReply={() => discuss({ replyToMessageId: message.id })}
                  onLocate={() => {
                    const anchor = message.anchor;
                    if (!anchor || anchor.contentFingerprint !== session.contentFingerprint ||
                      lesson.steps[anchor.cursor]?.id !== anchor.stepId || anchor.cursor >= session.revealed) {
                      setNotice('原白板位置暂时无法定位，请在当前讲解中查看。'); return;
                    }
                    if (standalonePractice) { setStandalonePractice(false); setShowChat(true); }
                    void selectBoard(anchor.stepId, Math.floor(anchor.cursor / 3), anchor);
                  }}
                  onBusy={setBusy} pause={pause} beforeAnswer={() => revisionQueue.current} onSession={receive}/>}
              {message.role === 'assistant' && <div className="cl-reply-reading-controls">{readingReply===message.id
                ? <button className="cl-read-reply" onClick={pause}>{replyReadingMode==='audio'?'■ 停止朗读':'■ 停止阅读'}</button>
                : <><button className="cl-read-reply" onClick={()=>void readReply(message.id,'text')}>按句阅读这段回答</button>
                  {session.speech.available && message.modelId !== teachingProject && message.modelName !== teachingProjectName &&
                    <button className="cl-read-reply" onClick={()=>void readReply(message.id,'audio')}>♪ 朗读这段回答</button>}</>}</div>}</article>;
  }
  const subtitle = replySubtitle || (session.revealed ? classroomStepUnits(session,current)[session.sentenceCursor ?? 0]?.text : '准备好后，点击 ▶ 开始。');
  return <main className="cl-room ws-activity-shell" data-dots={dots} data-mobile={mobile} data-practice={standalonePractice} data-assistant={showChat} style={{ '--cl-chat-width': showChat ? chatWidth + 'px' : '0px' } as React.CSSProperties}>
    <ActivityWorkspaceNavigation context={session.navigationContext} activityId={session.id} onRequestNavigate={(href,proceed,kind)=>{
      const destination=new URL(href,window.location.href),current=new URL(window.location.href);
      if(navigationAllowed.current || kind==='commit' && !progress.unsettled() && destination.origin===current.origin &&
        destination.pathname===current.pathname && projectDraft===session.projectDraft && (!unprotectedPractice||practiceProtected)) {
        pause(); proceed();
      } else requestExit(proceed);
    }}/>
    {standalonePractice && practice(true)}
    {progress.blocked && !exit && recovery()}
    {checkSource&&<FrozenCheckSource sessionId={session.id} sourceKey={checkSource} onClose={()=>setCheckSource('')}/>}
    {visualOpen&&<VisualPanel session={session} visuals={visuals} onClose={()=>setVisualOpen(false)}/>}
    <section className="cl-board-area" aria-label="教学白板"><div className="cl-titlebar"><button aria-label="离开课堂" onClick={() => requestExit()}><ClassroomIcon name="close"/></button>
      <button className="cl-title" data-classroom-tour="connection" title={lesson.title} onClick={() => setTab('history')}>
        <span className="cl-current-title">{lesson.title}</span>
        <span className="cl-signal" data-sync={progress.state} data-offline={progress.offline} title={progress.label} aria-label={progress.label} role="img">
          {progress.offline && progress.state === 'saved' ? '离线' : <ClassroomIcon name="signal" size={22}/>}
        </span>
      </button></div>
      <div className="cl-board-tools"><button aria-label="缩小白板" onClick={() => setZoom(Math.max(50, zoom - 10))}>−</button><button aria-label="重置缩放" onClick={() => setZoom(100)}>{zoom}%</button><button aria-label="放大白板" onClick={() => setZoom(Math.min(180, zoom + 10))}>＋</button><i/>
        <button aria-label="上一页白板" onClick={() => turnBoardPage(page - 1)} disabled={page === 0}>‹</button>
        <span role="status" aria-label="白板页码">{Math.min(page + 1, pageCount)} / {pageCount}</span>
        <button aria-label="下一页白板" onClick={() => turnBoardPage(page + 1)} disabled={page + 1 >= pageCount}>›</button><i/>
        <button className="cl-visual-tool" aria-label="补一张讲解图" title="为当前讲解补一张参考图" disabled={!session.revealed||standalonePractice} onClick={()=>{pause();setVisualOpen(true);}}><span aria-hidden="true">▧</span>配图</button><button data-classroom-tour="notes" aria-label="导出课堂笔记" onClick={()=>void exportNotes()}><ClassroomIcon name="share"/></button><button data-classroom-tour="settings" aria-label="课堂设置" onClick={() => setSettings(true)}><ClassroomIcon name="settings"/></button><button aria-label="切换对话面板" onClick={() => setShowChat(!showChat)}><ClassroomIcon name="panel"/></button></div>
      <div className="cl-mobile-tabs"><button onClick={() => { cancelVoice(); setMobile('board'); }} data-active={mobile === 'board'}>白板</button>
        <button onClick={() => { following.current = true; setMobile('chat'); }} data-active={mobile === 'chat'}>对话与练习</button></div>
      <div className="cl-board-scroll" ref={boardScroll}><div className="cl-board-paper" data-handwriting={handwriting} style={{ zoom: zoom / 100 }}>
        {session.revealed === 0 && <div className="cl-board-welcome"><span>欢迎来到课堂白板</span><h1>{lesson.title}</h1><p>{lesson.objective}</p>
          <button disabled={busy} onClick={() => { pause(); setPlaying(true); }}>▶ 开始学习</button><small>{lesson.steps.slice(0,4).map(step=>step.title).join(' · ')}</small></div>}
        {lesson.steps.slice(page * 3, Math.min(session.revealed, (page + 1) * 3)).map((step, index) => <section className="cl-board-step" id={'board-' + step.id} key={step.id} data-current={step.id === current.id}>
          <span className="cl-step-phase">{String(page * 3 + index + 1).padStart(2, '0')} / {stepLabel(step)}</span>
          {step.phase==='orient' && session.courseId==='sociology-foundations' && <p className="cl-orient-objective">
            {lesson.title} · {lesson.objective}
          </p>}
          <BoardStep step={step} sentence={session.sentenceCursor ?? 0} full={step.id !== current.id}
            units={classroomStepUnits(session,step)} active={!replyUnit}
            codeContext={{ownerUserId:session.ownerUserId,sessionId:session.id}} onExperiment={pause}/>
          {lesson.roundingExperiment && step.phase === 'orient' && <RoundingExperiment key={lesson.id} onInteract={pause}/>}
          {visuals.rows.filter(row=>row.selected&&row.stepId===step.id).map(row=><VisualImage key={row.id} row={row}/>)}
          {step.id === current.id && step.phase === 'check' && !!lesson.questions.length && !standalonePractice &&
            <button ref={checkpointButton} className="cl-expand-practice" disabled={busy} onClick={openCheckpoint}>
              {lesson.questions.every(question => session.answers.some(answer => answer.questionId === question.id)) ?
                '回看本节检查' : '做一道随堂检查题'}
            </button>}
        </section>)}
        {session.messages.filter(message => message.board?.page === page).map(message => <section className="cl-board-step cl-ai-board" key={message.id} id={'board-' + message.id}>
          <span className="cl-step-phase">AI 补充 · 回到问题本身</span><ReplyBoard message={message} onInteract={pause}
            throughUnitId={replyUnit?.messageId===message.id&&expandedReply!==message.id?replyUnit.unitId:undefined} onExpand={()=>setExpandedReply(message.id)}/></section>)}
      </div></div>
      <footer className="cl-board-footer"><button data-classroom-tour="sound" aria-label={muted ? '开启讲解声音' : '静音讲解'}
        onClick={toggleMute} disabled={!session.speech.available}><ClassroomIcon name={muted ? "muted" : "volume"}/></button>
        <p className="cl-subtitle" aria-live="off" data-sentence={session.sentenceCursor ?? 0}>{subtitle}</p>
        {!standalonePractice && <LessonReplay session={session} moments={timeline.moments} pause={pause}/>}
      </footer>
    </section>
    {showChat && <><div className="cl-divider" role="separator" aria-label="调整对话面板宽度" aria-orientation="vertical" aria-valuenow={chatWidth} aria-valuemin={320} aria-valuemax={650} tabIndex={0}
      onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); }} onPointerMove={event => { if (event.buttons === 1) setChatWidth(Math.max(320, Math.min(650, window.innerWidth - event.clientX - 20))); }}
      onKeyDown={event => { if (event.key === 'ArrowLeft') setChatWidth(Math.min(650, chatWidth + 20)); if (event.key === 'ArrowRight') setChatWidth(Math.max(320, chatWidth - 20)); }}/>
      <WorkspaceDialog active={standalonePractice && practiceNarrow} onClose={closePracticeAssistant} returnFocus={standalonePractice ? practiceAssistantButton.current : undefined}>
      <aside id="classroom-assistant-panel" className="cl-chat-panel" role={standalonePractice && practiceNarrow ? 'dialog' : undefined} aria-modal={standalonePractice && practiceNarrow || undefined} aria-label={standalonePractice ? '练习助教' : undefined}><header data-classroom-tour="history"><b><ClassroomIcon name="chat"/> {standalonePractice ? '练习助教' : '对话记录'}</b><button aria-label="隐藏对话面板" onClick={closePracticeAssistant}><ClassroomIcon name="close" size={18}/></button></header>
        <div className="cl-chat-tabs" role="tablist" aria-label="课堂内容">{(['history', 'practice', 'project'] as const).map((value, index) =>
          <button key={value} role="tab" aria-selected={tab === value} onClick={() => { setTab(value); if (value !== 'history') pause(); }}>
            {['讲解与插问', '课堂练习', '单元项目'][index]}</button>)}</div>
        <div className="cl-history" aria-label="课堂对话历史" ref={historyElement} onScroll={event => {
          const target = event.currentTarget; following.current = target.scrollHeight - target.scrollTop - target.clientHeight < 100;
        }}>
          {tab === 'history' && <>
            <ClassroomRetentionDisplay session={session} onProtectionChange={setRetentionUnsafe}/>
            {(session.materialNotice || lesson.generatedNotice) && <p className="cl-source-notice">{session.materialNotice ?? lesson.generatedNotice}</p>}
            {lesson.sourceReferences?.length&&<details className="cl-source-references"><summary>核对本课来源（{lesson.sourceReferences.length}）</summary>{lesson.sourceReferences.map((reference,index)=><article key={index}>{session.sourceCheckId?<button onClick={()=>{pause();setCheckSource(reference.sourceKey);}}>{reference.title} · 来源 {reference.page} ↗</button>:<Link href={reference.href}>{reference.title} · {reference.locator ?? `来源 ${reference.page}`} ↗</Link>}<p>{reference.quote}</p></article>)}</details>}
            {standalonePractice && <p className="cl-practice-assistant-note">需要提示或解释时可以问我。我会帮你分析概念和条件，请先保留自己的判断。</p>}
            {!standalonePractice && !session.revealed && <div className="cl-history-empty"><small>课堂提纲</small><h2>{lesson.title}</h2><p>{lesson.objective}</p><ol>{lesson.steps.map(step => <li key={step.id}>{step.title}</li>)}</ol></div>}
            {standalonePractice ? session.messages.map(renderMessage) : timeline.turns.map((turn,i)=>{
              if (turn.kind==='message') return renderMessage(turn.message);
              const {step,index} = turn.frames[0];
              return <article className="cl-teacher-turn" key={'lesson-'+i+'-'+step.id} data-current={step.id===current.id}>
                <small>{turn.revisit ? '回看原句' : i===0 ? time(session.createdAt) : stepLabel(step)}</small>
                {turn.frames.map(unit=><p key={unit.unitId} data-unit-id={unit.unitId} className="cl-transcript-line">{unit.text}</p>)}
                <button className="cl-board-link" onClick={()=>void selectBoard(step.id,Math.floor(index/3))}>♧ {step.title}</button>
              </article>;
            })}
            <div className="cl-speaking" role="status">{busy ? '● 正在思考你的问题…' : readingReply ? replyReadingMode==='audio'?'● 正在朗读回答…':'● 正在按句阅读…' : playing ? '● ' + audioState : '讲解已暂停'}{session.status === 'completed' ? ' · 讲解已读' : ''}</div>
          </>}
          {tab === 'practice' && <>
            {checkpointOpen && <section className="cl-checkpoint-guide" aria-label="白板检查点">
              <h3 ref={checkpointHeading} tabIndex={-1}>{current.title}</h3>
              <p>先写下自己的判断，需要时可以打开提示。</p>
              <button className="cl-expand-practice" disabled={busy} onClick={returnFromCheckpoint}>回到原讲解</button>
            </section>}
            <button className="cl-expand-practice" onClick={() => {
              pause(); setCheckpointOpen(false); setStandalonePractice(true); setShowChat(false); setTab('history');
            }}>展开独立练习 ↗</button>
            {practice(false)}
          </>}
          {tab === 'project' && <div className="cl-project-editor"><small>实践项目</small><h2>{unit?.project.title ?? '把知识带到新情境'}</h2><p>{unit?.project.brief ?? '写一个新的例子，说明你使用了什么概念，以及还需要哪些证据。'}</p><ul>{unit?.project.rubric.map(item => <li key={item}>{item}</li>)}</ul>
            {session.projectHref && <Link className="ws-open-activity" href={session.projectHref}>打开分阶段项目、量规与提交历史 →</Link>}<p>下面保留原课堂草稿；可在项目工作区主动带入参考区。</p>
            <label>我的项目草稿<textarea value={projectDraft} maxLength={20000} onChange={event => { setProjectDraft(event.target.value); setProjectSaved(false); }}/></label>
            <button disabled={busy} onClick={() => { pause(); setBusy(true); void save({ projectDraft }).then(() => setProjectSaved(true)).catch(error => setNotice(error.message)).finally(() => setBusy(false)); }}>保存项目草稿</button>
            <button disabled={busy || !projectDraft.trim()} onClick={() => {
              pause(); setBusy(true);
              void save({ projectDraft }).then(() => {
                setProjectSaved(true);
                setQuestion('请按事实与推断、概念运用、替代解释、证据局限四方面核对我的项目草稿，指出下一步需要验证什么。');
                setTab('history');
              }).catch(error => setNotice(error.message)).finally(() => setBusy(false));
            }}>请老师核对草稿</button>
            {projectSaved && session.projectDraft === projectDraft && <p role="status">草稿已保存，重新打开仍可继续。</p>}
          </div>}
        </div>
        <div className="cl-room-notice" role="status">{session.contentStatus && session.contentStatus !== 'current' && !standalonePractice && <span>正在查看保留的旧版课堂，内容与作答按当时版本保存。{session.contentStatus === 'archived' && <button onClick={() => openAnother(lesson.id, 'history', true)}>打开新版讲解</button>}</span>}{notice}{notice && <button onClick={() => setNotice('')} aria-label="关闭提示">×</button>}{narrationFailed && <button onClick={() => { setNarrationFailed(false); setMuted(true); setPlaying(true); setNotice('已切到文字讲解。'); }}>文字继续</button>}</div>
        <div className="cl-session-navigation"><button onClick={() => {
          pause(); setTab('history'); setPreviousCount(count => count + 1);
          void progress.previous().then(value => {
            setPage(Math.floor(value.cursor / 3));
            setNotice('');
          }).catch(error => setNotice(error.message)).finally(() => setPreviousCount(count => count - 1));
        }} disabled={session.cursor === 0 || previousBlocked}>‹ 上一步</button>
          <span>{session.cursor + 1} / {lesson.steps.length}</span><button onClick={() => void advance()} disabled={busy}>下一步 ›</button>
          {session.previewCraftId ? <button disabled={busy} onClick={()=>requestExit()}>回蓝图生成下一课 →</button>
            : session.status === 'completed' && nextLesson && <button onClick={() => openAnother(nextLesson.id)}>下一课 →</button>}
        </div>
        <ClassroomTurnStatus state={turns} onReturn={turn=>void returnToTurn(turn)} onEdit={command=>{
          if (command.modelId === teachingProject) {
            setTypedQuestion(command.message);
            teaching.restoreProjectModel(command.desktopModelId ?? '');
          } else setModelId(command.modelId);
          setQuestion(command.message); setIntent(command.intent);
          turnDraft.setContext(command.scratchVersionId ? {questionId:command.questionId,scratchVersionId:command.scratchVersionId,practiceFocus:command.practiceFocus}
            : command.practiceFocus ? { questionId: command.questionId, practiceFocus: command.practiceFocus }
            : command.replyToMessageId ? { replyToMessageId: command.replyToMessageId } : {});
          if (command.unitId === classroomStepUnits(session, current)[session.sentenceCursor ?? 0]?.id) turnDraft.playback(session, command.playback);
          setNotice('已保留原提问和模型。修改后发送将另建一次提问，请先核对原回答。');
          questionInput.current?.focus();
        }}/>
        <form className="cl-input" onSubmit={event => void ask(event)}>
          {linkedTeaching ? <small>{teachingDisclosure['linked-classroom']}</small> :
            <ClassroomIntentPicker value={intent} disabled={busy} onChange={(value,prompt)=>{capturePlayback();pause();setIntent(value);if(prompt)setQuestion(prompt);}}/>}
          {!teaching.selected && (related.replyToMessageId || related.questionId) && <div className="cl-follow-target">
            <span>{related.replyToMessageId ? '追问 · ' + (session.messages.find(m => m.id === related.replyToMessageId)?.content.slice(0, 36) ?? '原回答')
              : '第 ' + (lesson.questions.findIndex(q => q.id === related.questionId) + 1) + ' 题 · ' +
                (related.scratchVersionId ? '演算辅导 · 发送校对文字，不含原图或笔迹' : related.practiceFocus === 'reason' ? '分析错因' : '迁移练习')}</span>
            <button type="button" onClick={() => turnDraft.setContext({})}>取消关联</button>
          </div>}
          {turnDraft.volatile && shownQuestion.trim() && <small>本标签页暂时无法保存草稿，请先复制文字。</small>}
          <div className="cl-compose-row">
          <textarea ref={questionInput} aria-label="向课堂老师提问" value={shownQuestion} placeholder="输入问题，Ctrl + 回车发送" maxLength={2000}
            aria-keyshortcuts="Control+Enter Meta+Enter" onChange={event => {
              if (playing || readingReply || listening) { capturePlayback(); pause(); }
              setTypedQuestion(event.target.value); setQuestion(event.target.value);
            }} onKeyDown={event => {
              if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return;
              event.preventDefault();
              if (!event.repeat && !busy && turns.loaded && !turns.uncertain) event.currentTarget.form?.requestSubmit();
            }}/>
          <button data-classroom-tour="microphone" type="button" title={teaching.selected ? '语音识别后请确认发送到小九' : '语音识别成功后自动发送，按 Esc 取消'}
            aria-description={teaching.selected ? '语音识别后请确认发送到小九' : '语音识别成功后自动发送，按 Esc 取消'} aria-label={listening ? '停止语音输入' : '语音提问'}
            disabled={!listening && (busy || !turns.loaded || Boolean(turns.uncertain) || !teaching.canSend)} onClick={microphone} data-listening={listening}>♩</button>
          <button data-classroom-tour="playback" type="button" aria-label={playing ? '暂停讲解' : '继续讲解'} disabled={busy} onClick={() => { const resume = !playing; pause(); setTab('history'); setPlaying(resume); }}>{playing ? 'Ⅱ' : '▷'}</button>
          {shownQuestion.trim() ? <button type="submit" aria-label="发送课堂问题"
            disabled={busy||!turns.loaded||Boolean(turns.uncertain)||!teaching.canSend}>↑</button>
            : <button type="button" aria-label="停止课堂讲解" onClick={pause}>■</button>}</div>
          <XiaojiuModelPicker error={platform.error} onRetry={platform.reload} catalog={catalog} value={modelId} onChange={setModelId} compact disabled={busy || listening}/>
          {teaching.panel}
        </form>
      </aside></WorkspaceDialog></>}
    {!showChat && !standalonePractice && <button className="cl-show-chat" onClick={() => setShowChat(true)}>打开对话与控制 ▤</button>}
    {settings && <WorkspaceDialog onClose={()=>{pause();setSettings(false);}}><div className="cl-modal-backdrop"><section className="cl-settings" role="dialog" aria-modal="true" aria-label="课堂设置"><header><h2>课堂设置</h2><button aria-label="关闭课堂设置" onClick={() => setSettings(false)}>×</button></header>
      <h3>讲解音色 <span>{session.speech.available ? session.speech.voices.find(item => item.id === voice)?.label ?? 'AI 语音' : '文字讲解'}</span></h3><div className="cl-voice-grid" role="radiogroup" aria-label="课堂音色">{visibleVoices.map((item, index) => <div className="cl-voice-choice" key={item.id} data-active={voice === item.id}>
        <button className="cl-voice-select" role="radio" aria-checked={voice === item.id} onClick={() => setVoice(item.id)} onKeyDown={event => {
          if (!['ArrowRight','ArrowLeft','ArrowUp','ArrowDown'].includes(event.key)) return; event.preventDefault();
          const next = (index + (['ArrowRight','ArrowDown'].includes(event.key) ? 1 : -1) + visibleVoices.length) % visibleVoices.length;
          setVoice(visibleVoices[next].id); event.currentTarget.closest('.cl-voice-grid')?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
        }}><span className="cl-voice-wave" aria-hidden="true">{[5,10,14,8,12].map((height,index) => <i key={index} style={{height}}/>)}</span><span><b>{item.classroomPreset?presetNames[item.classroomPreset]:item.label}</b><small><span>{item.description??((session.speech.provider==='openai'?'OpenAI':'MiniMax')+' · '+item.label)}</span>{item.language&&<span>{item.language}</span>}</small></span></button>
        <button className="cl-voice-preview" aria-label={(voicePreview.active === item.id ? '停止试听：' : '试听音色：') + item.label} disabled={!canPreview} onClick={() => void voicePreview.toggle(item.id,previewMode)}><ClassroomIcon name={voicePreview.active === item.id ? 'stop' : 'play'} size={12}/></button>
        {voice === item.id && <i aria-hidden="true">✓</i>}</div>)}</div>
      {!!extraVoices.length&&<div className="cl-extra-voices"><label>其他可用音色<select aria-label="其他可用音色" value={extraVoices.some(item=>item.id===voice)?voice:''} onChange={event=>{if(event.target.value)setVoice(event.target.value);}}><option value="" disabled>选择其他音色</option>{extraVoices.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select></label><button disabled={!canPreview||!extraVoices.some(item=>item.id===voice)} onClick={()=>void voicePreview.toggle(voice,previewMode)}>试听所选音色</button></div>}
      {session.speech.preview&&<div className="cl-preview-modes" role="group" aria-label="试听内容"><button aria-pressed={previewMode==='neutral'} onClick={()=>{voicePreview.stop();setPreviewMode('neutral');}}>音色样本</button><button aria-pressed={previewMode==='current'} disabled={session.revealed<=session.cursor} onClick={()=>{voicePreview.stop();setPreviewMode('current');}}>当前句</button></div>}
      {session.speech.available && <p className="cl-preview-notice" role="status">{voicePreview.notice || (previewMode==='neutral'&&session.speech.preview?'试听固定中性句，比较声音后再选择；所选音色和学习进度保持原样。':session.revealed > session.cursor ? '试听已出现的当前句，所选音色与学习进度保持原样。' : '开始讲解后，可以试听已出现的当前句。')}</p>}
      {!session.speech.available && <p>当前未配置云端语音，课程仍可逐步阅读。</p>}
      <h3>讲解速度 <span>{speed}×</span></h3><input className="cl-speed-slider" type="range" min="0" max="5" step="1" aria-label="课堂语速" aria-valuetext={speed + '倍速'} value={[0.5,0.75,1,1.25,1.5,2].indexOf(speed)}
        style={{'--cl-rate-percent': ([0.5,0.75,1,1.25,1.5,2].indexOf(speed) * 20) + '%'} as React.CSSProperties} onChange={event => setSpeed([0.5,0.75,1,1.25,1.5,2][Number(event.target.value)])}/>
      <div className="cl-speed-grid">{[0.5, 0.75, 1, 1.25, 1.5, 2].map(value => <button key={value} data-active={speed === value} onClick={() => setSpeed(value)}>{value}×</button>)}</div>
      <h3>白板字体</h3><div className="cl-font-grid"><button data-active={handwriting} onClick={() => setHandwriting(true)}><b className="cl-handwriting">Aa Bb</b><span>手写体</span></button><button data-active={!handwriting} onClick={() => setHandwriting(false)}><b>Aa Bb</b><span>标准体</span></button></div>
      <h3>显示</h3><button className="cl-toggle" role="switch" aria-checked={dots} onClick={() => setDots(!dots)}><div><b>背景点阵</b></div><span data-checked={dots}/></button>
      <h3>帮助</h3><button className="cl-toggle" onClick={openTour}><div><b>重新查看引导</b></div>↗</button>
      <CaptionUpgradeControl state={captions}/>
      {noteMessages.length !== session.messages.length && <p>本课堂关联孩子档案，导出和打印笔记均不含你在小九项目中的私人问答。</p>}
      <button className="cl-print" onClick={()=>void exportNotes('markdown')}>导出 Markdown 文字笔记</button>
      <button className="cl-print" disabled={printBusy||captions.busy} onClick={()=>void printNotes()}>{printBusy?'正在准备参考图…':'打印 / 保存 PDF 笔记'}</button>{printBusy&&<p role="status">参考图完整读取后会打开打印。关闭设置可取消等待。</p>}<p className="cl-settings-note">音色在下一句生效，倍速同步当前音频。暂停后会从当前句开头继续。</p>
    </section></div></WorkspaceDialog>}
    {tourOpen && <ClassroomToolTour onClose={finishTour} onStep={tourStep}/>}
    {exit && <WorkspaceDialog onClose={cancelExit} busy={operationBusy} returnFocus={exitFocus.current}>
      <div className="cl-modal-backdrop"><section className="cl-exit-dialog" role="dialog" aria-modal="true" aria-label="离开课堂确认">
        <h2>要暂时离开课堂吗？</h2>
        {progress.blocked ? recovery() : <p>{progress.label}。离开前将确认断点并保存项目草稿，练习选择不会自动提交。</p>}
        {unprotectedPractice&&!practiceProtected&&<p role="alert">本机暂不能保护完整练习草稿，请先下载副本后离开。</p>}
        {retentionUnsafe&&<p role="alert">原教学时间命令尚未完整保留，请返回“教学时间与复测间隔”下载副本，再离开。</p>}
        <footer>
          <button disabled={operationBusy} onClick={cancelExit}>继续学习</button>
          {unprotectedPractice&&<button disabled={busy} onClick={()=>{
            try { practiceDraft.download(); setPracticeProtected(true); }
            catch { setNotice('副本尚未生成，请继续保留当前页面。'); }
          }}>下载练习副本</button>}
          <button disabled={busy||retentionUnsafe||unprotectedPractice&&!practiceProtected} onClick={() => void saveAndLeave()}>保存并离开</button>
        </footer>
      </section></div>
    </WorkspaceDialog>}
    {award && <div className="cl-modal-backdrop"><section className="cl-award" role="dialog" aria-modal="true" aria-label="课堂学习里程碑"><span>✧</span><small>本课讲解已完成</small><h2>{lesson.title}</h2><button autoFocus onClick={() => { setAward(false); setTab('practice'); }}>去检查理解 →</button><button onClick={() => setAward(false)}>稍后再做</button></section></div>}
    <article className="cl-print-notes"><h1>{lesson.title}</h1><p>{lesson.objective}</p>{lesson.steps.slice(0, session.revealed).map(step => <section key={step.id}><BoardStep step={step} sentence={0} full print/>{visuals.rows.filter(row=>row.selected&&row.stepId===step.id).map(row=><VisualImage key={row.id} row={row}/>)}</section>)}
      <h2>课堂插问</h2>{noteMessages.map(message => <section key={message.id}>
        <p><b>{message.role === 'user' ? '我：' : '老师：'}</b>{message.role === 'assistant' ? <ReplyText text={message.content}/> : message.content}</p>
        {message.board && <ReplyBoard message={message} print/>}</section>)}
      <h2>项目草稿</h2><p>{projectDraft}</p></article>
  </main>;
}
