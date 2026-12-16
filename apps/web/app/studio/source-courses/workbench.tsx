'use client';
import { LoginLink } from '../../../components/login-link';
import * as React from 'react';
import Link from 'next/link';
import type { CourseSourceSnapshot, SourceCoursePreflight, SourceCoverage, SourceCourseAuthoring, SourceCourseContent, SourceCourseSummary, SourceCourseView, StudioSourceMaterial, StudioSubject } from '@study-agent/contracts';
import { apiResponse } from '../../../lib/api';
import { modelTaskFailure, taskErrorText, taskRequest } from '../../../lib/model-task-feedback';
import { teachingProject } from '../../../lib/teaching-project';
import type { CourseCraftView } from '@study-agent/contracts';
import { refusedCourseWrite } from '../../../lib/course-craft-recovery';
import { loadLearners } from '../../../lib/learners';
import { useSessionUser } from '../../../lib/session-user';
import { XiaojiuModelPicker,useXiaojiuModels } from '../../../components/xiaojiu-model-picker';
import { StudioNavigation } from '../studio-navigation';
import { CourseLessonStatus,CourseProjectStatus } from '../course-activity';
import { WorkspaceDialog } from '../workspace-dialog';
import { courseAssistantHref } from '../../../lib/assistant-course-navigation';
import { SourceCourseLifecyclePanel } from './lifecycle-panel';
import { SourceCourseContentEditor, downloadTeachingDraft } from './content-editor';
import { GenerationOrigin, GenerationProgress, GenerationReview } from './generation-panel';
import { courseCraftHref } from '../../../lib/course-craft-navigation';
import {PdfMaterialUploader,PdfProcessingProgress,MaterialPageSelection} from './pdf-material';
import { SourcePreflightDialog,SourceCoveragePanel } from './compilation-panel';
import { MissingCheckAction } from './missing-check-action';
import { courseLibraryHref, copyCourseFilters, sourceCourseBasis, sourceCourseCredit } from '../course-library-state';
import { SourceCourseCheckPanel } from './check-panel';
import { SourceCourseObjectiveEstimates } from './objective-estimates';
import { SourceReader } from './source-reader';
import { SourceCourseBaselinePanel, SourceCoursePracticePanel, SourceCourseTabs, restoreSourceCoursePanel, type SourceCoursePanel } from './course-tabs';
import { intentKey, recallTopic, recallMaterialDraft, restoreSelection, saveMaterialDraft,
  planNote, resourceRoles, studyPlans } from '../../../lib/course-intent';
import { learningContextIssue } from '../../../lib/learning-context';
import { materialsReturn, withMaterialsReturn } from '../../../lib/materials-navigation';
import '../workspace.css';
import './source-courses.css';
import './check-panel.css';

type Material={material:StudioSourceMaterial;version:string};
type Choice=Record<string,{version:string;pages:number[]}>;
const states:Record<SourceCourseSummary['status'],string>={queued:'等待生成',generating:'正在编排讲解',ready:'等待你审阅',failed:'生成未完成',cancelled:'已取消生成',active:'可以开始学习',archived:'已归档'};
function courseState(row:SourceCourseSummary){
  return row.craftStage==='blueprint'?'蓝图待确认':row.craftStage==='lesson'?'已完成阶段复核':states[row.status];
}
const when=(value:string)=>new Date(value).toLocaleString('zh-CN');
export function SourceCourseWorkbench(){
  const identity=useSessionUser();return <SourceCourseWorkspace key={identity?identity.id+':'+identity.role:identity===undefined?'pending':'signed-out'} identity={identity}/>;
}
function SourceCourseWorkspace({identity}:{identity:ReturnType<typeof useSessionUser>}){
  const models=useXiaojiuModels(Boolean(identity));
  const[profiles,setProfiles]=React.useState<Array<{id:string;nickname:string;grade:number}>>([]),[studentId,setStudentId]=React.useState(''),[subject,setSubject]=React.useState<StudioSubject>('math');
  const[materials,setMaterials]=React.useState<Material[]>([]),[courses,setCourses]=React.useState<SourceCourseSummary[]>([]),[row,setRow]=React.useState<SourceCourseView|null>(null),[creating,setCreating]=React.useState(false);
  const[loading,setLoading]=React.useState(true),[busy,setBusy]=React.useState(''),[error,setError]=React.useState(''),[notice,setNotice]=React.useState('');
  const[choices,setChoices]=React.useState<Choice>({}),[title,setTitle]=React.useState(''),[goal,setGoal]=React.useState(''),[language,setLanguage]=React.useState<'source'|'zh-CN'|'en'>('source'),[minutes,setMinutes]=React.useState(15);
  const[textOpen,setTextOpen]=React.useState(false),[sourceTitle,setSourceTitle]=React.useState(''),[sourceText,setSourceText]=React.useState(''),[sourceKey,setSourceKey]=React.useState('');
  const[editing,setEditing]=React.useState(false),[editTitle,setEditTitle]=React.useState(''),[editGoal,setEditGoal]=React.useState(''),[lessons,setLessons]=React.useState<Array<{id:string;title:string;objective:string}>>([]);
  const[search,setSearch]=React.useState('');
  const[preflightOpen,setPreflightOpen]=React.useState(false),[preflight,setPreflight]=React.useState<SourceCoursePreflight|null>(null);
  const preflightOperation=React.useRef<AbortController|null>(null),preflightInput=React.useRef<object|null>(null),preflightScope=React.useRef('');
  React.useEffect(()=>()=>preflightOperation.current?.abort(),[]);
  const[pagePreview,setPagePreview]=React.useState<CourseSourceSnapshot|null>(null);
  const pending=React.useRef<{signature:string;key:string}|null>(null),filePending=React.useRef<{signature:string;key:string}|null>(null),textUpload=React.useRef<HTMLInputElement>(null),generation=React.useRef(0),mounted=React.useRef(true);
  const editRevision=React.useRef(0);
  const [author,setAuthor]=React.useState<SourceCourseAuthoring|null>(null),[leave,setLeave]=React.useState<(()=>void)|null>(null);
  const authorBaseline=React.useRef(''),displayedHref=React.useRef('');
  const authorDirty=Boolean(author&&JSON.stringify(author.content)!==authorBaseline.current),authorDirtyRef=React.useRef(false);authorDirtyRef.current=authorDirty;
  const scope:Record<string,string>=studentId?{studentId,subject}:{};
  const scopeRef=React.useRef('');scopeRef.current=JSON.stringify([identity?.id,studentId,studentId?subject:null]);
  const scopeKey=scopeRef.current;
  const [uncertain,setUncertain]=React.useState<Record<string,Record<string,unknown>>>({});
  const original=uncertain[scopeKey];
  const [pollRevision,setPollRevision]=React.useState(0);
  const [draftKey,setDraftKey] = React.useState('');
  const [draftNotice,setDraftNotice] = React.useState('');
  const [plan,setPlan] = React.useState(studyPlans[0]);
  const [roles,setRoles] = React.useState<Record<string,string>>({});
  const planSummary = planNote(plan,roles,Object.keys(choices));
  const goalForModel = [goal,planSummary].filter(Boolean).join('\n');
  React.useEffect(()=>{
    if (!draftKey || loading || !creating || row || draftKey!==intentKey(identity?.id??'',studentId,subject)) return;
    if (!saveMaterialDraft(draftKey,{topic:recallTopic(draftKey),title,goal,choices,language,minutes,plan,roles}))
      setDraftNotice('本标签页无法保存草稿，请先复制内容再离开。');
  },[draftKey,identity,loading,creating,row,studentId,subject,title,goal,choices,language,minutes,plan,roles]);
  function resetCreation(){
    setDraftKey('');setDraftNotice('');setPlan(studyPlans[0]);setRoles({});
    setTitle('');setGoal('');setSourceTitle('');setSourceText('');setTextOpen(false);
    setPagePreview(null);setPreflight(null);preflightInput.current=null;setError('');setNotice('');
  }
  function route(params:URLSearchParams,push=true){window.history[push?'pushState':'replaceState'](null,'','/studio/source-courses?'+params);setSearch(params.toString());displayedHref.current=window.location.href;}
  const query=new URLSearchParams(search),materialBack=materialsReturn(new URLSearchParams(search).get('materialsReturn')),backHref=materialBack??courseLibraryHref(row && !row.studentId ? search + '&courseScope=adult' : search);
  const returnLesson = query.get('returnLesson');
  const currentPanel = restoreSourceCoursePanel(query.get('panel'));
  React.useEffect(() => {
    if (!returnLesson || !row?.lessons.some(lesson=>lesson.id===returnLesson) || loading) return;
    const item = document.getElementById('sc-return-'+returnLesson);
    if (item) { item.focus({ preventScroll: true }); item.scrollIntoView({block:'center'}); }
  }, [row?.id, returnLesson, loading, currentPanel]);
  const selectedSource=row?.sources.find(source=>source.key===sourceKey)??row?.sources[0];
  const selectedMaterials=materials.filter(item=>item.material.studentId===(studentId||null)&&item.material.subject===(studentId?subject:null));
  const chosenCount=Object.values(choices).reduce((sum,item)=>sum+item.pages.length,0),chosenChars=selectedMaterials.reduce((sum,item)=>sum+item.material.pages.filter(page=>choices[item.material.id]?.pages.includes(page.page)).reduce((count,page)=>count+(page.textCharacters??page.text.length),0),0);
  const hasChanged=selectedMaterials.some(item=>choices[item.material.id]&&choices[item.material.id].version!==item.version);
  const inputDirty=creating&&Boolean(goal||title||chosenCount),editDirty=editing||authorDirty;
  React.useEffect(()=>{const warn=(event:BeforeUnloadEvent)=>{if(inputDirty||editDirty){event.preventDefault();event.returnValue='';}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[inputDirty,editDirty]);
  React.useEffect(()=>{if(!authorDirty)return;const guard=(event:MouseEvent)=>{if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;const anchor=(event.target as Element)?.closest?.('a[href]') as HTMLAnchorElement|null;if(!anchor||anchor.target==='_blank'||anchor.hasAttribute('download'))return;
    event.preventDefault();event.stopPropagation();const href=anchor.href;setLeave(()=>()=>{window.location.assign(href);});};document.addEventListener('click',guard,true);return()=>document.removeEventListener('click',guard,true);},[authorDirty]);
  async function beginContent(lessonId?:string,selected?:SourceCourseView){const target=selected??row;if(!target||busy)return;setBusy('authoring');setError('');const version=++generation.current;
    try{const value=await taskRequest<SourceCourseAuthoring>('/learning/source-courses/'+target.id+(target.compilation?'/lessons/'+encodeURIComponent(lessonId??target.lessons[0].id)+'/authoring':'/authoring'),{method:'POST',body:'{}'});if(mounted.current&&version===generation.current){authorBaseline.current=JSON.stringify(value.content);setAuthor(value);setNotice('');}}
    catch(caught){if(mounted.current)setError(taskErrorText(caught));}finally{if(mounted.current)setBusy('');}}
  async function saveContent(content:SourceCourseContent){if(!author)return;const path='/learning/source-courses/'+author.courseId+(author.lessonId?'/lessons/'+encodeURIComponent(author.lessonId)+'/content':'/content'),body=author.lessonId?{expectedRevision:author.revision,title:content.title,overview:content.overview,content:content.lessons[0]}:{expectedRevision:author.revision,content};const value=await write<SourceCourseView>('content-edit',path,body,'PATCH');if(value){setRow(value);setAuthor(null);setLeave(null);setNotice('完整教学稿已保存。请重新审阅后确认课程。');}}
  function closeContent(){if(authorDirty)setLeave(()=>()=>setAuthor(null));else setAuthor(null);}
  async function refresh(context=scope){
    const signature=JSON.stringify([identity?.id,context.studentId??'',context.studentId?context.subject:null]);
    const filters=new URLSearchParams(context),[files,list]=await Promise.all([taskRequest<Material[]>('/learning/source-courses/materials?view=catalog&'+filters),taskRequest<SourceCourseSummary[]>('/learning/source-courses?'+filters)]);
    if(mounted.current&&scopeRef.current===signature){setMaterials(files);setCourses(list);}
  }
  React.useEffect(()=>{
    mounted.current=true;setAuthor(null);authorDirtyRef.current=false;if(!identity){setLoading(false);return;}
    const controller=new AbortController();
    const restore=async(force:unknown=false)=>{
      if(force!==true&&authorDirtyRef.current){window.history.pushState(null,'',displayedHref.current);
        setLeave(()=>()=>{authorDirtyRef.current=false;setAuthor(null);window.history.back();});return;}
      preflightOperation.current?.abort();setPreflightOpen(false);setBusy(value=>value==='preflight'?'':value);displayedHref.current=window.location.href;setAuthor(null);const version=++generation.current;setLoading(true);setError('');setRow(null);setEditing(false);setChoices({});setMaterials([]);setCourses([]);
      try{const params=new URLSearchParams(window.location.search);setSearch(params.toString());
        const issue=learningContextIssue(window.location.search);if(issue)throw new Error(issue);
        const independent=params.get('courseScope')==='adult'||params.get('audience')==='independent';
        if(independent&&identity.role==='student')throw new Error('学生学习身份不能进入成人独立资料，请返回自己的学习资料。');
        const [available,course]=await Promise.all([loadLearners(controller.signal),params.get('course')?taskRequest<SourceCourseView>('/learning/source-courses/'+encodeURIComponent(params.get('course')!),{signal:controller.signal}):Promise.resolve(null)]);
        if(version!==generation.current||controller.signal.aborted)return;
        const requested=params.get('studentId')??params.get('student'),selected=requested??course?.studentId??(identity.role==='student'?available[0]?.id??'':'');
        const requestedSubject=params.get('subject'),nextSubject=(requestedSubject??course?.subject??'math') as StudioSubject;
        if(selected&&!available.some(profile=>profile.id===selected)&&course?.studentId!==selected)throw new Error('这个学习档案当前不可用，请返回学习首页核对。');
        if(course&&((requested!==null&&course.studentId!==(selected||null))||(independent&&course.studentId)||(course.studentId&&requestedSubject&&course.subject!==requestedSubject)))throw new Error('课程与链接中的学习档案或学科不一致，请从原资料重新选择。');
        if(scopeRef.current!==JSON.stringify([identity.id,selected,selected?nextSubject:null]))resetCreation();
        setProfiles(available);setStudentId(selected);setSubject(nextSubject);
        const filters=new URLSearchParams(selected?{studentId:selected,subject:nextSubject}:{}),[files,list]=await Promise.all([taskRequest<Material[]>('/learning/source-courses/materials?view=catalog&'+filters,{signal:controller.signal}),taskRequest<SourceCourseSummary[]>('/learning/source-courses?'+filters,{signal:controller.signal})]);
        if(version!==generation.current||controller.signal.aborted)return;
        const scopedFiles=files.filter(item=>(item.material.studentId??null)===(selected||null)&&(item.material.subject??null)===(selected?nextSubject:null));
        const material=params.get('material'),page=Number(params.get('page')??1),match=scopedFiles.find(item=>item.material.id===material);
        if(material&&!match)throw new Error('所选原资料不属于当前学习对象或当前不可访问，请返回来源资料重新选择。');
        setMaterials(scopedFiles);setCourses(list);setRow(course);setCreating(!course&&params.get('new')==='1');setSourceKey(params.get('source')??'');
        if (!course && params.get('new')==='1' && params.get('fromCraft')==='1' && !match) {
          const key = intentKey(identity.id,selected,nextSubject);
          const topic = recallTopic(key);
          const draft = recallMaterialDraft(key,topic);
          const selection = restoreSelection(draft?.choices??{},scopedFiles);
          setChoices(selection);
          setTitle(draft?.title??topic.slice(0,180));
          setGoal(draft?.goal??topic.slice(0,1000));
          setLanguage(draft?.language??'source');setMinutes(draft?.minutes??15);
          setPlan(draft?.plan && studyPlans.includes(draft.plan)?draft.plan:studyPlans[0]);
          setRoles(Object.fromEntries(Object.keys(selection).map(id=>[id,resourceRoles.find(role=>role===draft?.roles?.[id])??resourceRoles[0]])));
          setDraftNotice(Object.keys(selection).length!==Object.keys(draft?.choices??{}).length
            ? '有资料版本已变化或不再可用，请重新勾选对应原页。' : topic.length>1000
              ? '已带入主题前 1000 字，完整主题仍在建课页。请核对学习目标。':'');
          setDraftKey(key);
        } else setDraftKey('');
        if(match){if(!match.material.pages.some(item=>item.page===page))throw new Error('所选原文页不在这份资料中，请返回原资料重新核对。');setChoices({[match.material.id]:{version:match.version,pages:[page]}});}
        if(course?.studentId&&requested===null){params.set('studentId',course.studentId);params.set('subject',course.subject??nextSubject);route(params,false);}
      }catch(caught){if(!controller.signal.aborted&&version===generation.current)setError(taskErrorText(caught));}finally{if(!controller.signal.aborted&&version===generation.current)setLoading(false);}
    };
    void restore(true);window.addEventListener('popstate',restore);return()=>{mounted.current=false;generation.current++;controller.abort();window.removeEventListener('popstate',restore);};
  },[identity]);
  React.useEffect(()=>{if(!row||row.craftStage||!['queued','generating'].includes(row.status)&&row.task?.state!=='cancel_requested')return;
    const controller=new AbortController();let inFlight=false;
    const poll=async()=>{if(inFlight)return;inFlight=true;try{let value=await taskRequest<SourceCourseView>('/learning/source-courses/'+row.id+(row.compilation?'/progress':''),{signal:controller.signal});if(row.compilation&&!['queued','generating'].includes(value.status))value=await taskRequest<SourceCourseView>('/learning/source-courses/'+row.id,{signal:controller.signal});if(!controller.signal.aborted){setRow(value);setError('');}}
      catch(caught){
        if(!controller.signal.aborted){
          clearInterval(timer);
          setError(taskErrorText(caught)+' 已暂停刷新，请读取已保存状态。');
        }
      }finally{inFlight=false;}};
    const timer=setInterval(()=>void poll(),1500);
    return()=>{controller.abort();clearInterval(timer);};
  },[row?.id,row?.status,row?.task?.state,row?.craftStage,pollRevision]);

  React.useEffect(()=>{if(error)document.querySelector('.sc-error')?.scrollIntoView({block:'center'});},[error]);
  async function write<T>(kind:string,path:string,body:object,method='POST'):Promise<T|undefined>{
    if(busy)return;const signature=kind+JSON.stringify(body),requestKey=pending.current?.signature===signature?pending.current.key:crypto.randomUUID();pending.current={signature,key:requestKey};setBusy(kind);setError('');setNotice('');
    try{const value=await taskRequest<T>(path,{method,body:JSON.stringify({...body,requestKey})});if(!mounted.current)return;pending.current=null;return value;}
    catch(caught){if(mounted.current)setError(taskErrorText(caught));}finally{if(mounted.current)setBusy('');}
  }
  function contextParams(){const params=copyCourseFilters(search,new URLSearchParams(studentId?{studentId,subject}:{}));if(materialBack)params.set('materialsReturn',materialBack);return params;}
  function open(value:{id:string}){const version=++generation.current,params=contextParams();params.set('course',value.id);route(params);setLoading(true);setRow(null);setEditing(false);setCreating(false);void taskRequest<SourceCourseView>('/learning/source-courses/'+value.id).then(row=>{if(version===generation.current)setRow(row);}).catch(caught=>{if(version===generation.current)setError(taskErrorText(caught));}).finally(()=>{if(version===generation.current)setLoading(false);});}
  function startNew(){generation.current++;setRow(null);setCreating(true);setEditing(false);setError('');setNotice('');const params=contextParams();params.set('new','1');route(params);}
  function changeScope(value:string,nextSubject=subject){
    resetCreation();
    generation.current++;setRow(null);setAuthor(null);setEditing(false);preflightOperation.current?.abort();setPreflightOpen(false);setBusy(value=>value==='preflight'?'':value);setStudentId(value);setSubject(nextSubject);setChoices({});setMaterials([]);setCourses([]);const params=copyCourseFilters(search,new URLSearchParams(value?{studentId:value,subject:nextSubject}:{}));if(creating)params.set('new','1');if(materialBack)params.set('materialsReturn',materialBack);route(params);void refresh(value?{studentId:value,subject:nextSubject}:{}).catch(caught=>setError(taskErrorText(caught)));}
  function toggle(item:Material,page:number,checked:boolean){setChoices(current=>{const pages=checked?[...new Set([...(current[item.material.id]?.pages??[]),page])]:current[item.material.id]?.pages.filter(value=>value!==page)??[];const next={...current};if(pages.length)next[item.material.id]={version:item.version,pages:pages.sort((a,b)=>a-b)};else delete next[item.material.id];return next;});}
  async function addText(event:React.FormEvent){event.preventDefault();const value=await write<Material>('text','/learning/source-courses/materials/text',{title:sourceTitle,sections:sourceText.split(/\n\s*---\s*\n/).map(value=>value.trim()).filter(Boolean),...scope});
    if(value){setTextOpen(false);setSourceText('');setSourceTitle('');await refresh();setChoices(current=>({...current,[value.material.id]:{version:value.version,pages:[1]}}));setNotice('文字资料已保存，已选中第一段。');}}
  async function uploadText(file:File){if(busy)return;if(file.size>1024*1024){setError('文字文件不能超过1MB，正文最多180000字。');return;}setBusy('upload-text');setError('');
    const signature = 'text:' + JSON.stringify([file.name, file.size, file.lastModified, scope]);
    if (filePending.current?.signature !== signature) filePending.current = { signature, key: crypto.randomUUID() };
    const data = new FormData();
    data.append('file', file);
    data.append('title', file.name.replace(/\.[^.]+$/u, '').slice(0, 180) || '文字资料');
    data.append('requestKey', filePending.current.key);
    if (studentId) { data.append('studentId', studentId); data.append('subject', subject); }
    try {
      const response = await apiResponse('/learning/source-courses/materials/text-file', { method: 'POST', body: data });
      const payload = await response.json();
      if (!response.ok || payload.error) throw new Error(payload.error?.message ?? '上传未确认，请重选同一文件重试。');
      const value = payload.data as Material;
      filePending.current = null;
      await refresh();
      setChoices(current => ({ ...current, [value.material.id]: { version: value.version, pages: value.material.pages.map(page => page.page) } }));
      setNotice('原始文字文件已保存，已选中全文的' + value.material.pageCount + '个片段，可以继续调整范围。');
    }
    catch(caught){setError(taskErrorText(caught));}finally{setBusy('');if(textUpload.current)textUpload.current.value='';}}
  function acceptPdf(value:Material){if(!mounted.current)return;setMaterials(current=>[value,...current.filter(item=>item.material.id!==value.material.id)]);setNotice('');}
  async function refreshPdf(id:string){const version=generation.current;try{const value=await taskRequest<Material>('/learning/source-courses/materials/'+id);if(mounted.current&&version===generation.current)setMaterials(current=>current.map(item=>item.material.id===id?value:item));}catch(caught){if(mounted.current&&version===generation.current)setError(taskErrorText(caught));}}
  function choosePages(item:Material,pages:number[]){setChoices(current=>{const next={...current};if(pages.length)next[item.material.id]={version:item.version,pages};else delete next[item.material.id];return next;});}
  function closePreflight(){if(busy==='generate')return;preflightOperation.current?.abort();setPreflightOpen(false);setBusy(value=>value==='preflight'?'':value);}
  async function generate(event:React.FormEvent){event.preventDefault();if(busy||original)return;
    if (goalForModel.length>1000) {setError('学习目标与资料用途合计超过 1000 字，请精简后再核对。');return;}
    const input={title,goal:goalForModel,language,minutesPerSession:minutes,modelId:models.modelId,...scope,selections:Object.entries(choices).map(([materialId,selection])=>({materialId,...selection}))},operation=new AbortController();preflightOperation.current?.abort();preflightOperation.current=operation;preflightInput.current=structuredClone(input);preflightScope.current=scopeRef.current;setPreflight(null);setPreflightOpen(true);setBusy('preflight');setError('');
    try{const value=await taskRequest<SourceCoursePreflight>('/learning/source-courses/preflight',{method:'POST',body:JSON.stringify(input),signal:operation.signal});if(!operation.signal.aborted&&scopeRef.current===preflightScope.current)setPreflight(value);}
    catch(caught){if(!operation.signal.aborted)setError(taskErrorText(caught));}finally{if(preflightOperation.current===operation){preflightOperation.current=null;if(!operation.signal.aborted)setBusy('');}}}
  async function confirmPreflight(){
    if(!preflight?.valid||!preflightInput.current||scopeKey!==preflightScope.current||original)return;
    await submitCourse({...preflightInput.current,...(preflight.requiresLongMode?{mode:'long'}:{}),
      previewFingerprint:preflight.fingerprint,requestKey:crypto.randomUUID()});
  }
  async function submitCourse(command:Record<string,unknown>){
    if(busy||!identity)return;
    const path='/learning/source-courses',version=generation.current;
    const current=()=>mounted.current&&generation.current===version&&scopeRef.current===scopeKey;
    setBusy('generate');setError('');
    function clearCommand(){setUncertain(value=>{const next={...value};delete next[scopeKey];return next;});}
    try{
      const value=await taskRequest<SourceCourseView>(path,{method:'POST',body:JSON.stringify(command),
        headers:{'X-Study-Actor':identity.id}});
      if(!value?.id||(value.studentId??'')!==studentId||studentId&&value.subject!==subject)throw Error('未收到原课程回执');
      if(!current())return;
      if (draftKey) {saveMaterialDraft(draftKey);setDraftKey('');}
      clearCommand();setRow(value);setPreflightOpen(false);setCreating(false);
      const params=contextParams();params.set('course',value.id);route(params);
    }catch(caught){
      if(!current())return;
      if(refusedCourseWrite(caught,path)){
        clearCommand();setError(taskErrorText(caught));
      }else{
        setUncertain(value=>({...value,[scopeKey]:command}));setPreflightOpen(false);
        setError('暂时无法确认资料课程是否已受理，原资料选择和目标已保留。');
      }
    }finally{
      if(mounted.current)setBusy(value=>value==='generate'?'':value);
    }
  }
  function locateSource(sourceKey:string,chunkKey?:string){setSourceKey(sourceKey);const params=new URLSearchParams(search);params.set('source',sourceKey);if(chunkKey)params.set('chunk',chunkKey);else params.delete('chunk');route(params,false);requestAnimationFrame(()=>document.getElementById('sc-source-panel')?.scrollIntoView({block:'start'}));}
  async function openTeachingRecord(course: SourceCourseView) {
    const version = generation.current;
    const scope = course.studentId ? { studentId: course.studentId, subject: course.subject ?? subject } : null;
    setBusy('craft');
    try {
      const list = await taskRequest<CourseCraftView[]>('/learning/course-craft?' + new URLSearchParams(scope ?? { audience: 'self' }));
      if (!mounted.current || version !== generation.current) return;
      const record = list.find(item => item.courseId === course.id && item.studentId === course.studentId && item.modelId === teachingProject);
      if (!record) throw Error('未找到对应的主题建课记录，请从原学习对象的创建课程页面核对。');
      const target: Record<string, string> = scope ? { student: scope.studentId, subject: scope.subject } : { courseScope: 'adult' };
      window.location.assign('/studio?' + new URLSearchParams({ view: 'home', mode: 'craft', craft: record.id, ...target }));
    } catch (error) {
      if (mounted.current && version === generation.current) setError(taskErrorText(error));
    } finally { if (mounted.current) setBusy(''); }
  }
  function beginEdit(){if(!row)return;editRevision.current=row.revision;setEditTitle(row.title);setEditGoal(row.goal);setLessons(row.lessons.map(lesson=>({id:lesson.id,title:lesson.title,objective:lesson.objective})));setEditing(true);}
  async function saveEdit(event:React.FormEvent){event.preventDefault();if(!row)return;const value=await write<SourceCourseView>('edit','/learning/source-courses/'+row.id,{expectedRevision:editRevision.current,title:editTitle,goal:editGoal,lessons},'PATCH');if(value){setRow(value);setEditing(false);setNotice('修改已保存，请重新审阅后确认。');}}
  async function control(action:'confirm'|'cancel'|'retry'|'archive'){if(!row)return;const value=await write<SourceCourseView>(action,'/learning/source-courses/'+row.id+'/'+action,{expectedRevision:row.revision,...(action==='confirm'?{fingerprint:row.fingerprint}:action==='archive'?{}:{expectedTaskVersion:row.task?.version})});if(value){setRow(value);setNotice(action==='confirm'?'课程已确认，可以进入课堂。':action==='retry'?'同一任务已重新排队。':action==='archive'?'课程已归档，旧课堂记录仍保留。':'生成已取消，旧任务不能发布课程。');}}
  async function reload(){
    const version=generation.current;
    try{
      if(row){
        const current=await taskRequest<SourceCourseView>('/learning/source-courses/'+row.id);
        if(version!==generation.current||!mounted.current)return;
        setRow(current);setPollRevision(v=>v+1);
      }else await refresh();
      if(version===generation.current)setError('');
    }catch(caught){if(version===generation.current)setError(taskErrorText(caught));}
  }
  async function materialAction(item:Material,action:'review'|'retry'){
    const value=await write<StudioSourceMaterial>('material-'+action,`/learning/studio/materials/${item.material.id}/${action==='review'?'structure/review':'process/retry'}`,{expectedUpdatedAt:item.material.updatedAt??item.material.createdAt});if(value){await refresh();setNotice(action==='review'?'识别结构的人工确认已保存。':'资料已重新排队处理。');}
  }
  const lessonHref=(lessonId:string,tab='history',sessionId?:string,returnPanel?:SourceCoursePanel)=>withMaterialsReturn('/studio/classroom?'+copyCourseFilters(search,new URLSearchParams({sourceCourseId:row!.id,lesson:lessonId,tab,...(sessionId?{session:sessionId}:{}),...(returnPanel?{returnPanel}:{}),...(row?.studentId?{returnStudent:row.studentId,returnSubject:row.subject??'math'}:{})})),materialBack);
  // 232 §4.2: once a course is open for learning it shows the five course tabs; review and generation keep one page.
  const learning=Boolean(row&&['active','archived'].includes(row.status)&&!['draft','discarded'].includes(row.versioning?.state??'')&&row.lessons.length);
  const panel=currentPanel,shows=(value:SourceCoursePanel)=>!learning||panel===value;
  const credit = sourceCourseCredit(row?.origin);
  const isTopic = row?.origin === 'ai-topic';
  const sections = row?.units?.length ? row.units : [{
    title:'', objective:'', lessonIndices:row?.lessons.map((_,index)=>index) ?? []
  }];
  function selectPanel(value:SourceCoursePanel){
    const params=new URLSearchParams(search);
    params.set('panel',value);
    params.delete('returnLesson');
    route(params,false);
  }
  const sourceAside=row&&<aside className="sc-evidence" id="sc-source-panel"><header><small>LEARN WITH THE SOURCE</small><h2>{isTopic ? row.topicSource === 'topic' ? '建课主题' : '核对建课依据' : '回到原文核查'}</h2></header>
    <label>课程引用的页或段<select aria-label="课程引用来源" value={selectedSource?.key??''} onChange={event=>locateSource(event.target.value)}>
      {row.sources.map(source=><option key={source.key} value={source.key}>{source.title} · 第{source.page}{source.kind==='text'?'段':'页'}</option>)}</select></label>
    {!selectedSource&&<p role="status">这门课没有可打开的原文。请在单元中查看讲解，或返回资料区补充来源。</p>}
    {selectedSource&&<SourceReader key={selectedSource.key+':'+(query.get('chunk')??'')} source={selectedSource} courseId={row.compilation?row.id:undefined} chunkKey={query.get('chunk')??undefined}/>}</aside>;
  if(identity===undefined||loading)return <main className="sc-gate" role="status">正在恢复资料课程…</main>;
  if(!identity)return <main className="sc-gate"><h1>把自己的资料，变成可以学下去的课程。</h1><p>登录后保留原文、课程和课堂断点。</p><LoginLink>登录学习工作台 →</LoginLink></main>;
  return <main className="sc-shell"><StudioNavigation active={row ? 'courses' : 'materials'} context={{subject,...(studentId?{studentId}:{audience:'self' as const})}}/><div className="sc-body">
    <header className="sc-top"><div><Link href={backHref}>{materialBack?'‹ 返回来源资料':'‹ 返回我的课程'}</Link><h1>{row?row.title:'从资料建课'}</h1>{row&&<p>{row.goal}</p>}</div><button disabled={Boolean(busy)||Boolean(author)} onClick={startNew}>＋ 从资料创建课程</button></header>
    {error&&!preflightOpen&&<div className="sc-error" role="alert"><b>这次操作尚未确认成功</b><p>{error}</p><button disabled={Boolean(busy)} onClick={()=>void reload()}>读取已保存状态</button></div>}{notice&&<p className="sc-notice" role="status">{notice}</p>}
    {creating&&!row&&original&&<div className="sc-error" role="status">
      <p>请先核对「{String(original.title)}」的建课回执。恢复只使用上次确认的资料和目标。</p>
      <button type="button" disabled={Boolean(busy)} onClick={()=>void submitCourse(original)}>用同一请求恢复资料课程</button>
    </div>}
    {!row&&<div className="sc-context"><label>学习对象<select aria-label="资料课程学习对象" disabled={Boolean(busy)||identity.role==='student'} value={studentId} onChange={event=>changeScope(event.target.value)}>{identity.role!=='student'&&<option value="">我自己 · 私人资料</option>}{studentId&&!profiles.some(profile=>profile.id===studentId)&&<option value={studentId}>当前课程的学习档案</option>}{profiles.map(profile=><option key={profile.id} value={profile.id}>{profile.nickname} · {profile.grade}年级</option>)}</select></label>{studentId&&<label>学科<select value={subject} onChange={event=>changeScope(studentId,event.target.value as StudioSubject)}><option value="math">数学</option><option value="chinese">语文</option><option value="english">英语</option><option value="chemistry">化学</option></select></label>}<span>{studentId?'仅使用当前档案授权的材料':'不用创建儿童档案，私人资料保存在当前账号。'}</span></div>}
    {!row&&!creating&&<section className="sc-library"><header><h2>课程与生成记录</h2><Link href={'/studio/source-courses?'+contextParams()}>刷新列表</Link></header>{!courses.length?<div className="sc-empty"><span>▤</span><h3>从一份熟悉的资料开始。</h3><p>保留原文、提炼讲解、练习与下次继续的位置。</p><button className="sc-primary" onClick={startNew}>选择资料 →</button></div>:courses.map(course=><button className="sc-course-row" key={course.id} onClick={()=>open(course)}><span>▤</span><div><small>{course.versioning?'第 '+course.versioning.number+' 版 · ':''}{course.versioning?.state==='withdrawn'?'已撤回':course.versioning?.state==='discarded'?'已放弃修订':courseState(course)} · {sourceCourseCredit(course.origin)?.label ?? (course.studentId?'学生资料课':'成人资料课')}</small><h3>{course.title}</h3><p>{course.goal}</p><small>{course.craftStage ? '等待你确认 · ' : course.lessonCount+' 课 · '+course.viewed+' 课讲解已读 · '}{when(course.updatedAt)}</small></div><b>打开 →</b></button>)}</section>}
    {!row && creating && draftKey && <div className="sc-intent-return">
      <Link href={courseCraftHref(studentId,subject)}>← 返回主题建课</Link>
      <span role="status">{draftNotice || '已在本标签页保留主题和选页。提交前可核对给模型的资料。'}</span>
    </div>}
    {!row&&creating&&<form className="sc-create" onSubmit={event=>void generate(event)}><section className="sc-sources"><header><div><small>01 · 资料来源</small><h2>选择原页与正文</h2></div><div><button type="button" disabled={Boolean(busy)} onClick={()=>setTextOpen(true)}>粘贴文字</button><button type="button" disabled={Boolean(busy)} onClick={()=>textUpload.current?.click()}>导入文字文件</button><input type="file" hidden ref={textUpload} accept=".txt,.md,text/plain,text/markdown" onChange={event=>{const file=event.target.files?.[0];if(file)void uploadText(file);}}/></div></header>
      <PdfMaterialUploader key={scopeRef.current} scope={scope} disabled={Boolean(busy)} onSaved={acceptPdf}/><p>本次最多120页/段、180000字。较长资料先整理原文片段，再逐课编写；提交前会核对完整范围和预算。</p>{!selectedMaterials.length&&<div className="sc-empty"><h3>先放入你的资料。</h3><p>可以直接粘贴文字，也可以复用已经处理的 PDF 原页。</p></div>}
      {selectedMaterials.map(item=><details className="sc-material" key={item.material.id} open><summary><span>{item.material.kind==='text'?'TEXT':'PDF'}</span><b>{item.material.title}</b><small>{item.material.pageCount?item.material.pageCount+(item.material.kind==='text'?'段':'页'):'页数待识别'} · {item.material.status==='queued'||item.material.status==='processing'?'结构处理中':item.material.status==='failed'?'处理失败':item.material.structure?.reviewRequired?'需对照原页':'可选正文'}</small></summary>
        {item.material.kind!=='text'&&<PdfProcessingProgress material={item.material} onRefresh={()=>void refreshPdf(item.material.id)}/>}
        {item.material.pages.length>0&&<MaterialPageSelection material={item.material} disabled={Boolean(busy)||!['ready','needs_review'].includes(item.material.status??'ready')} onSelect={pages=>choosePages(item,pages)}/>}
        <div className="sc-material-pages">{item.material.pages.map(page=><div className="sc-page" key={page.page}><label><input type="checkbox" checked={choices[item.material.id]?.pages.includes(page.page)??false} disabled={Boolean(busy)||!['ready','needs_review'].includes(item.material.status??'ready')||(page.textCharacters??page.text.length)<20} aria-label={'选择 '+item.material.title+' 第'+page.page+(item.material.kind==='text'?'段':'页')} onChange={event=>toggle(item,page.page,event.target.checked)}/><b>第{page.page}{item.material.kind==='text'?'段':'页'}</b><small>{page.textCharacters??page.text.length}字</small></label>{page.textCharacters===undefined&&<details><summary>核对这段正文</summary><pre>{page.text}</pre></details>}
          <button className="sc-page-preview" type="button" onClick={()=>setPagePreview({key:'preview',materialId:item.material.id,page:page.page,title:item.material.title,kind:item.material.kind??'pdf',text:page.text,textCharacters:page.textCharacters,blocks:page.blocks??[],sha256:item.material.sha256,version:item.version,fingerprint:item.version,structureReviewRequired:item.material.structure?.reviewRequired??false})}>核对正文与原页</button></div>)}</div>
        {item.material.kind==='text'&&['failed','cancelled'].includes(item.material.status??'')&&<button type="button" disabled={Boolean(busy)} onClick={()=>void materialAction(item,'retry')}>重试资料处理</button>}
        {item.material.structure?.reviewRequired&&['ready','needs_review'].includes(item.material.status??'ready')&&<button type="button" disabled={Boolean(busy)} onClick={()=>void materialAction(item,'review')}>已对照原页确认结构</button>}
        {item.material.studentId&&<Link href={'/studio?'+new URLSearchParams({view:'materials',student:item.material.studentId,subject:item.material.subject??'math'})}>到资料工作区核对原页、表格和公式 →</Link>}
      </details>)}
      {hasChanged&&<p className="sc-error">已选资料的版本发生变化，请取消勾选后重新对照正文。</p>}<div className="sc-source-budget" data-over={chosenCount>120||chosenChars>180000}><b>已选 {chosenCount} 页/段</b><span>{chosenChars.toLocaleString()} / 180,000 字</span></div></section>
      <section className="sc-goal"><small>02 · 学习目标</small><h2>想从中学会什么？</h2><label>课程名称<input required maxLength={180} value={title} onChange={event=>setTitle(event.target.value)} placeholder="例如：从社区观察理解社会学"/></label><label>学习目标<textarea required minLength={5} maxLength={1000} value={goal} onChange={event=>setGoal(event.target.value)} placeholder="写清想理解、解释或做到什么。"/></label><div className="sc-preferences"><label>讲解语言<select value={language} onChange={event=>setLanguage(event.target.value as typeof language)}><option value="source">沿用来源语言</option><option value="zh-CN">中文</option><option value="en">English</option></select></label><label>每次学习预算<select value={minutes} onChange={event=>setMinutes(Number(event.target.value))}>{[5,10,15,20,30,45,60].map(value=><option key={value} value={value}>{value} 分钟</option>)}</select></label></div><XiaojiuModelPicker error={models.error} onRetry={models.reload} catalog={models.catalog} value={models.modelId} onChange={models.setModelId} disabled={Boolean(busy)}/>
        <fieldset className="sc-plans" disabled={Boolean(busy)||Boolean(original)}>
          <legend>怎么学</legend>
          <label>学习安排<select value={plan} onChange={event=>setPlan(event.target.value)}>
            {studyPlans.map(label=><option key={label}>{label}</option>)}</select></label>
          {Object.keys(choices).map((id,index)=>{
            const item = materials.find(file=>file.material.id===id);
            return item && <label key={id}>第{index+1}份 · {item.material.title}
              <select aria-label={item.material.title+'的用途'} value={roles[id]??resourceRoles[0]}
                onChange={event=>setRoles({...roles,[id]:event.target.value})}>
                {resourceRoles.map(role=><option key={role}>{role}</option>)}
              </select></label>;
          })}
          {planSummary && <p>将随学习目标发送的要求<br/>{planSummary}</p>}
        </fieldset>
        <div className="sc-confirm-note"><b>先生成候选，再由你确认。</b><p>模型只读取所选正文。课程保留来源引用与版本；生成题用于学习反馈，内容仍需核查。</p></div><button className="sc-primary" disabled={Boolean(busy)||Boolean(original)||!chosenCount||chosenCount>120||chosenChars>180000||hasChanged}>{busy==='generate'?'正在保存生成任务…':'生成课程蓝图 →'}</button></section></form>}
    {row&&<>
      <div className="sc-course-meta">
        <span data-state={row.status}>{row.versioning?.state==='withdrawn'?'已撤回':row.versioning?.state==='discarded'?'已放弃修订':courseState(row)}</span>
        <small>{isTopic ? 'AI 主题课 · ' + sourceCourseBasis(row) : credit?.label ?? row.modelName ?? '所选模型'} · {row.input.language==='en'?'英文讲解':row.input.language==='zh-CN'?'中文讲解':'沿用来源语言'} · 每次预算 {row.input.minutesPerSession} 分钟</small>
        <small>内容待核查 · 不作为正式能力测量</small>
      </div>
      <SourceCourseLifecyclePanel key={identity.id+':'+row.id} row={row} viewerId={identity.id} resumeHref={row.lastSessionId&&row.lastLessonId?lessonHref(row.lastLessonId,'history',row.lastSessionId):undefined} canManage={row.permissions.manage&&identity.role!=='student'} disabled={Boolean(busy)||editing||Boolean(author)} onUpdated={value=>{setRow(value);void refresh().catch(error=>setError(error.message));}} onOpen={open} onRevision={value=>{generation.current++;setRow(value);setAuthor(null);setEditing(false);const params=contextParams();params.set('course',value.id);route(params);if(value.status==='ready')void beginContent(undefined,value);}}/>
      <SourceCourseTabs enabled={learning} value={panel} onChange={selectPanel}>
      {learning&&(panel==='baseline'||panel==='checks')&&
        <MissingCheckAction course={row} panel={panel} onSwitch={selectPanel}/>}
      {learning&&panel==='baseline'&&<SourceCourseBaselinePanel row={row}>
        <SourceCourseCheckPanel key={'source-baseline:'+identity.id+':'+row.id} course={row} ownerId={identity.id} query={search} onRefresh={reload} purpose="baseline"/>
      </SourceCourseBaselinePanel>}
      {learning&&panel==='practices'&&<SourceCoursePracticePanel row={row} practiceHref={(lessonId,sessionId)=>lessonHref(lessonId,'practice',sessionId,'practices')}><section className="sc-course-project" aria-label="资料课程项目"><small>COURSE PROJECT</small><h3>把资料应用到自己的新情境</h3><p>保留来源、产物、替代解释与验证计划。自评、AI建议和人工复核分别记录，不直接改变知识掌握结论。</p><footer><Link href={withMaterialsReturn('/studio/projects?'+copyCourseFilters(search,new URLSearchParams({sourceCourseId:row.id,returnPanel:'practices'})),materialBack)}>{row.status==='active'?'打开资料应用项目 →':'查看保留项目 →'}</Link>{row.studentId&&identity.role!=='student'&&<Link href={withMaterialsReturn('/studio/projects?'+copyCourseFilters(search,new URLSearchParams({sourceCourseId:row.id,studentId:row.studentId,returnPanel:'practices'})),materialBack)}>查看学习者项目</Link>}</footer>{Boolean(row.journey?.projects.length)&&<details className="ca-journey" aria-label="我的资料项目记录"><summary>我的项目记录（{row.journey!.projects.length}）</summary><p>这里是服务器记录。本机未保存副本在项目页单独恢复。</p><ul>{row.journey!.projects.map(project=><li key={project.projectId}><h3>{project.title}</h3><CourseProjectStatus value={project}/><div className="ca-links"><Link href={withMaterialsReturn('/studio/projects?'+copyCourseFilters(search,new URLSearchParams({sourceCourseId:row.id,project:project.projectId,unitId:project.unitId,stage:project.stageId,returnPanel:'practices'})),materialBack)}>继续这份项目 →</Link></div></li>)}</ul></details>}</section></SourceCoursePracticePanel>}
      {learning&&panel==='checks'&&<SourceCourseCheckPanel key={'source-check:'+identity.id+':'+row.id} course={row} ownerId={identity.id} query={search} onRefresh={reload}/>}
      {learning&&panel==='checks'&&<SourceCourseObjectiveEstimates row={row}/>}
      {shows('materials')&&<GenerationOrigin row={row}/>}{!row.craftStage&&['queued','generating','failed','cancelled'].includes(row.status)&&<GenerationProgress row={row}/>}
      {row.craftPreview&&(row.status!=='ready'||row.craftPreview.sessions.length>0)&&<section className="sc-craft-preview" aria-label="按课时学习">
        <h2>{row.craftStage==='blueprint'?'核对课程蓝图':row.craftStage==='lesson'?
          '已复核 '+row.generation?.reviewedLessons+' / '+row.generation?.plannedLessons+' 课':'按课时学习'}</h2>
        {row.craftPreview.sessions.length>0&&<>
          <p>已采用的课时可继续原课堂。确认整课前，只有你能进入这些课堂。</p>
          {row.craftPreview.sessions.map(session=><Link key={session.sessionId} href={lessonHref(session.lessonId,'history',session.sessionId)}>
            第 {session.index+1} 课 · {session.title} →</Link>)}
        </>}
        {row.status==='ready'?<p>已采用的课时保留原讲解和练习。若要修改这些课时，请先确认整课，再创建修订版。</p>:
          <Link className="sc-primary" href={courseCraftHref(row.studentId,row.subject,row.craftPreview.runId)}>
            {row.craftStage==='blueprint'?'返回蓝图确认':row.craftStage==='lesson'?'核对课时或继续生成':'返回主题建课记录'}</Link>}
      </section>}
      {row.sourceStatus!=='current'&&shows('materials')&&<p className="sc-source-warning">当前资料{row.sourceStatus==='changed'?'已更新':'已不可用'}。下面保留生成时的原文快照；等待审阅的旧预览不能直接确认。</p>}
      {!row.craftStage&&['queued','generating'].includes(row.status)&&<section className="sc-pending" role="status">
        <span>◌</span><small>课程生成</small>
        <h2>{row.task?.state==='retry_wait'?'等待服务端自动重试，无需重复提交。':
          row.status==='queued'?'材料已保存，等待开始。':'正在把原文整理成讲解与练习。'}</h2>
        <p>生成会保留来源、概念、示例、误区和检查题。你可以离开页面，回来恢复同一任务。</p>
        {row.permissions.manage&&!row.craftPreview&&<button disabled={Boolean(busy)} onClick={()=>void control('cancel')}>取消这次生成</button>}
      </section>}
      {['failed','cancelled'].includes(row.status)&&<section className="sc-pending">
        <small>{row.status==='cancelled'?'已取消生成':'生成未完成'}</small>
        <h2>{row.status==='cancelled'?'这次生成已经停止。':'这次还没有得到可用课程。'}</h2>
        {row.task?.errorCode === 'assistant_portal_uncertain' ? <p role="alert">{modelTaskFailure(row.task.errorCode)}</p> :
          row.task?.state==='cancel_requested'?<p role="status">正在等待服务端确认停止，完成后可重试原任务。</p>:
          <p>{modelTaskFailure(row.status==='failed'?row.task?.errorCode:null) ??
            '来源和目标已经保存。可以核对后重试，或者调整来源并创建新一轮生成。'}</p>}
        {row.permissions.manage&&!row.craftPreview&&row.task&&['failed','cancelled'].includes(row.task.state)&&(row.input.modelId === teachingProject ?
          <button disabled={Boolean(busy)} onClick={() => void openTeachingRecord(row)}>返回主题建课记录，核对小九进度</button> :
          <button disabled={Boolean(busy)||row.sourceStatus!=='current'||row.task.errorCode==='course_checkpoint_incompatible'}
            onClick={()=>void control('retry')}>重试已保存任务</button>)}
      </section>}
      {row.lessons.length>0&&!author&&shows('materials')&&<GenerationReview row={row}/>}{row.lessons.length>0&&shows('materials')&&<SourceCoveragePanel row={row} onSource={(part:SourceCoverage)=>locateSource(part.sourceKey,part.key)}/>}
      {learning&&panel==='materials'&&sourceAside}
      {row.lessons.length>0&&shows('outline')&&<div className="sc-review-layout" data-editor={Boolean(author)}><section className="sc-outline">{author?<>{author.lessonId&&<div className="sc-long-author-choice"><label>正在核对的课时<select aria-label="长课程审阅课时" value={author.lessonId} disabled={Boolean(busy)} onChange={event=>{const id=event.target.value;if(authorDirty)setLeave(()=>()=>void beginContent(id));else void beginContent(id);}}>{row.lessons.map((lesson,index)=><option key={lesson.id} value={lesson.id}>{index+1}. {lesson.title}</option>)}</select></label></div>}<SourceCourseContentEditor courseId={author.courseId} revision={author.revision} content={author.content} sources={author.sources??row.sources} busy={Boolean(busy)} dirty={authorDirty} generationInfo={author} onChange={content=>setAuthor(current=>current?{...current,content}:null)} onSave={saveContent} onCancel={closeContent}/></>:<><header><div><small>{row.status==='ready'?'03 · REVIEW BEFORE LEARNING':'COURSE OUTLINE'}</small><h2>{row.status==='ready'?'先看一遍这条学习路线。':isTopic?'课程单元':'从原文走向理解'}</h2></div>{row.status==='ready'&&row.permissions.manage&&!editing&&<div className="sc-author-actions"><button onClick={beginEdit}>修改蓝图</button>{identity.role!=='student'&&<button disabled={Boolean(busy)} onClick={()=>void beginContent()}>编辑讲解与练习</button>}</div>}</header>{row.overview&&<p className="sc-course-overview">{row.overview}</p>}
        {editing?<form className="sc-edit" onSubmit={event=>void saveEdit(event)}><label>审阅课程名称<input required maxLength={180} value={editTitle} onChange={event=>setEditTitle(event.target.value)}/></label><label>审阅课程目标<textarea required minLength={5} maxLength={1000} value={editGoal} onChange={event=>setEditGoal(event.target.value)}/></label>{lessons.map((lesson,index)=><fieldset key={lesson.id}><legend>课时 {index+1}</legend><label>课时标题<input required maxLength={100} value={lesson.title} onChange={event=>setLessons(current=>current.map(item=>item.id===lesson.id?{...item,title:event.target.value}:item))}/></label><label>课时目标<textarea required maxLength={350} value={lesson.objective} onChange={event=>setLessons(current=>current.map(item=>item.id===lesson.id?{...item,objective:event.target.value}:item))}/></label><button type="button" disabled={lessons.length<=1} onClick={()=>setLessons(current=>current.filter(item=>item.id!==lesson.id))}>移除此课时</button></fieldset>)}<footer><button type="button" onClick={()=>setEditing(false)}>放弃本次蓝图修改</button><button className="sc-primary" disabled={Boolean(busy)}>保存蓝图修改</button></footer></form>:
          sections.map((unit, unitIndex) => <React.Fragment key={unitIndex}>
            {unit.title && <div className="sc-unit-heading">
              <small>单元 {String(unitIndex+1).padStart(2,'0')} · {unit.lessonIndices.length} 课</small>
              <h3>{unit.title}</h3>
              <p>{unit.objective}</p>
            </div>}
            {unit.lessonIndices.map(index => {
              const lesson = row.lessons[index];
              const activity = row.journey?.lessons.find(item => item.lessonId === lesson.id);
              const sessionId = activity?.reading.sessionId;
              return <article className="sc-lesson" id={'sc-return-'+lesson.id} tabIndex={-1} key={lesson.id}><small>LESSON {String(index+1).padStart(2,'0')}</small><h3>{lesson.title}</h3><p>{lesson.objective}</p><div className="sc-citations">{lesson.sourceReferences?.map((reference,referenceIndex)=><button key={reference.sourceKey+':'+referenceIndex} onClick={()=>locateSource(reference.sourceKey,reference.chunkKey)}>↗ {reference.title} · {row.sources.find(source=>source.key===reference.sourceKey)?.kind==='text'?'段':'页'} {reference.page}</button>)}</div><details><summary>预览讲解与提炼板书</summary>{lesson.steps.map(step=><section className="sc-preview-step" key={step.id}><h4>{step.title}</h4><p>{step.narration}</p><ul>{step.blocks.filter(block=>block.kind==='points').flatMap(block=>block.items??[]).map((point,index)=><li key={index}>{point}</li>)}</ul></section>)}</details>
          <small>{lesson.questions.length} 道{credit?.practice ?? '生成练习'} · 两级提示</small>
                {(row.status==='active'||row.status==='ready'&&row.permissions.manage&&identity.role!=='student')&&
                  <a className="sc-assistant-entry" href={courseAssistantHref('material_lesson',row.id,lesson.id,row.studentId,row.subject)}>获取课时帮助</a>}
                <CourseLessonStatus value={activity}/>
                {row.status==='active' && <footer>
                  <Link className="sc-primary" href={lessonHref(lesson.id,'history',sessionId ?? undefined)}>
                    {sessionId?'继续讲解 →':'开始讲解 →'}
                  </Link>
                  <Link href={lessonHref(lesson.id,'practice',activity?.practice.sessionId ?? undefined)}>进入课堂练习</Link>
                </footer>}
              </article>;
            })}
          </React.Fragment>)}
        {row.status==='ready'&&!row.versioning?.parentCourseId&&!editing&&row.permissions.manage&&<footer className="sc-review-actions"><p>确认后保留这份内容版本；资料更新不会改写旧课堂。</p><button className="sc-primary" disabled={Boolean(busy)||row.sourceStatus!=='current'} onClick={()=>void control('confirm')}>{busy==='confirm'?'正在确认课程…':'确认课程，开始学习 →'}</button></footer>}

      </>}</section>{sourceAside}</div>}
      </SourceCourseTabs>
    </>}
    {preflightOpen&&<SourcePreflightDialog value={preflight} busy={busy} error={error} onClose={closePreflight} onConfirm={()=>void confirmPreflight()}/>}
    {textOpen&&<WorkspaceDialog onClose={()=>{if(!busy)setTextOpen(false);}} busy={Boolean(busy)}><form className="sc-dialog" role="dialog" aria-modal="true" aria-label="添加文字资料" onSubmit={event=>void addText(event)}><header><h2>保留一份原始资料</h2><button type="button" aria-label="关闭文字资料" disabled={Boolean(busy)} onClick={()=>setTextOpen(false)}>×</button></header>{error&&<p role="alert">{error}</p>}<label>资料名称<input required maxLength={180} value={sourceTitle} onChange={event=>setSourceTitle(event.target.value)}/></label><label>原始正文<textarea required minLength={20} maxLength={64000} value={sourceText} onChange={event=>setSourceText(event.target.value)}/></label><p>用单独一行 --- 分段，每段20至8000字，最多8段。原文会保存在当前{studentId?'学习档案':'账号'}。</p><button className="sc-primary" disabled={Boolean(busy)}>{busy?'正在保存…':'保存文字资料'}</button></form></WorkspaceDialog>}
    {pagePreview&&<WorkspaceDialog onClose={()=>setPagePreview(null)}><section className="sc-dialog" role="dialog" aria-modal="true" aria-label="核对资料原页"><header><h2>对照来源</h2><button aria-label="关闭资料原页" onClick={()=>setPagePreview(null)}>×</button></header><SourceReader source={pagePreview}/></section></WorkspaceDialog>}
    {leave&&<WorkspaceDialog onClose={()=>setLeave(null)} busy={Boolean(busy)}><section className="sc-dialog" role="dialog" aria-modal="true" aria-label="保留教学稿修改"><h2>教学稿还有未保存的修改</h2><p>可以返回编辑并保存，也可以把本页编辑稿导出后离开。导出文件包含题目答案，请自行保管。</p><footer><button disabled={Boolean(busy)} onClick={()=>setLeave(null)}>继续编辑</button><button disabled={Boolean(busy)} onClick={()=>{if(author)downloadTeachingDraft(author.content,author.courseId,author.revision);const action=leave;setLeave(null);authorDirtyRef.current=false;setAuthor(null);action();}}>导出副本并离开</button><button disabled={Boolean(busy)} onClick={()=>{const action=leave;setLeave(null);authorDirtyRef.current=false;setAuthor(null);action();}}>放弃修改并离开</button></footer></section></WorkspaceDialog>}
  </div></main>;
}
