'use client';
import * as React from 'react';
import Link from 'next/link';
import type { SourceCourseView,SourceCourseCheckView,SourceCourseCheckAuthoring,SourceCourseCheckContent } from '@study-agent/contracts';
import { OBJECTIVE_ESTIMATE_MIN_ANSWERS, sourceCheckBudget } from '@study-agent/contracts';
import { ApiRequestError,apiRequest } from '../../../lib/api';
import { modelTaskFailure } from '../../../lib/model-task-feedback';
import { XiaojiuModelPicker,useXiaojiuModels } from '../../../components/xiaojiu-model-picker';
import { WorkspaceDialog } from '../workspace-dialog';
import { CourseLessonStatus } from '../course-activity';
import { copyCourseFilters } from '../course-library-state';
import { materialsReturn, withMaterialsReturn } from '../../../lib/materials-navigation';
import { SourceCheckEditor } from './check-editor';
import { CheckManuscript } from './check-manuscript';
import { checkDocumentSlot,checkLocalPrefix,readCheckCopies,type CheckCommand,type CheckDraft } from './check-recovery';

type Preview={suggestedLessonIds:string[];
  valid:boolean;available:boolean;courseRevision:number;courseFingerprint:string;modelId:string;modelName:string;contextCharacters:number|null;maxContextCharacters:number;targets:Array<{lessonId:string;title:string;objective:string}>;errorCode:string|null};
function Coverage({targets}:{targets:SourceCourseCheckView['targets']}) {
  if(!targets.some(target=>target.questionCount!==undefined))return null;
  const limited=targets.filter(target=>Number(target.questionCount)<OBJECTIVE_ESTIMATE_MIN_ANSWERS);
  return <div className="sc-check-coverage">
    <ul>{targets.map(target=><li key={target.lessonId}>{target.title} · {target.questionCount} 道题
      {Number(target.questionCount)<OBJECTIVE_ESTIMATE_MIN_ANSWERS&&<strong> · 仅供观察</strong>}
    </li>)}</ul>
    {limited.length>0&&<p>有 {limited.length} 个目标不足 {OBJECTIVE_ESTIMATE_MIN_ANSWERS} 道题，无法据此判断是否达成。
      建议单独选择「{limited[0].title}」重新准备，或补足不同情境题后再确认。</p>}
  </div>;
}
const labels:Record<SourceCourseCheckView['status'],string>={queued:'等待出题',generating:'正在准备',ready:'待确认用于练习',failed:'准备未完成',cancelling:'正在取消',cancelled:'已取消',published:'当前已发布',superseded:'已保留为旧版',withdrawn:'已撤回'};
// The pre-course short test reuses this workflow with its own wording, local copies and return tab.
const panelCopy={
  check:{label:'资料课程独立核查',anchor:'source-course-unit-check',eyebrow:'INDEPENDENT CHECK',heading:'换一个情境，看看理解到了哪里。',
    lead:'逐题保留首答、帮助和反馈；AI生成题仍待内容审核。',prepare:'＋ 准备独立核查',dialog:'选择这次要核查的目标',
    start:'开始独立核查 →',resume:'继续本次核查 →',review:'复盘本次核查 →',candidate:'独立核查候选',current:'CURRENT CHECK',status:'单元核查',
    empty:'这门资料课程尚未设置独立核查。',returnPanel:'checks'},
  baseline:{label:'资料课程开课前短测',anchor:'source-course-baseline-check',eyebrow:'BASELINE CHECK',heading:'开课前先做一组短测，估计从哪里讲起。',
    lead:'在学习各课之前独立作答；结果按课时目标记作估计，不进入知识点掌握度。AI生成题仍待内容审核。',prepare:'＋ 准备开课前短测',
    dialog:'选择开课前短测的目标',start:'开始开课前短测 →',resume:'继续开课前短测 →',review:'复盘开课前短测 →',candidate:'开课前短测候选',
    current:'CURRENT BASELINE',status:'开课前短测',empty:'这门资料课程还没有开课前短测。',returnPanel:'baseline'},
} as const;
const commandLabels:Record<CheckCommand['kind'],string>={prepare:'准备题组',authoring:'审阅答案',edit:'保存题组修改',confirm:'确认用于练习',withdraw:'撤回当前题组',cancel:'取消准备',retry:'原模型重试'};
export function SourceCourseCheckPanel({course,ownerId,query,onRefresh,purpose='check'}:{course:SourceCourseView;ownerId:string;query:string;onRefresh:()=>Promise<void>;purpose?:'check'|'baseline'}){
  const models=useXiaojiuModels(course.permissions.manage),base='/learning/source-courses/'+course.id+'/checks';
  const copy=panelCopy[purpose],localCourse=purpose==='baseline'?course.id+'#baseline':course.id;
  const[rows,setRows]=React.useState<SourceCourseCheckView[]>([]),[loading,setLoading]=React.useState(course.permissions.manage),[error,setError]=React.useState(''),[notice,setNotice]=React.useState(''),[busy,setBusy]=React.useState(false),[storageWarning,setStorageWarning]=React.useState('');
  const[prepareOpen,setPrepareOpen]=React.useState(false),[selection,setSelection]=React.useState<string[]>([]),[preview,setPreview]=React.useState<Preview|null>(null),[previewing,setPreviewing]=React.useState(false);
  const[author,setAuthor]=React.useState<SourceCourseCheckAuthoring|null>(null),[content,setContent]=React.useState<SourceCourseCheckContent|null>(null),[closeDraft,setCloseDraft]=React.useState(false);
  const[action,setAction]=React.useState<{kind:'confirm'|'withdraw';view:SourceCourseCheckView}|null>(null),[ack,setAck]=React.useState(false),[warnings,setWarnings]=React.useState(false);
  const[commands,setCommands]=React.useState<Array<{key:string;value:CheckCommand}>>([]),[drafts,setDrafts]=React.useState<Array<{key:string;value:CheckDraft}>>([]),[recovery,setRecovery]=React.useState<CheckDraft|null>(null),[acceptNewBase,setAcceptNewBase]=React.useState(false);
  const alive=React.useRef(true),locked=React.useRef(false),operations=React.useRef(new Set<AbortController>()),previewRequest=React.useRef<AbortController|null>(null),ownCommand=React.useRef(''),ownDraft=React.useRef('');
  const panelElement=React.useRef<HTMLElement|null>(null),authorTrigger=React.useRef<HTMLElement|null>(null);
  const dirty=Boolean(author&&content&&JSON.stringify(content)!==JSON.stringify(author.content));
  const journey=purpose==='baseline'?course.journey?.baselineCheck:course.journey?.unitCheck,current=journey&&journey!=='not_configured'?journey.current:null;
  const scan=React.useCallback(()=>{try{setCommands(readCheckCopies('command',ownerId,localCourse));setDrafts(readCheckCopies('draft',ownerId,localCourse));}catch{setStorageWarning('本机存储不可用；当前稿只在本页保留，请先导出后离开。');}},[ownerId,localCourse]);
  const load=React.useCallback(async(signal?:AbortSignal)=>{if(!course.permissions.manage)return;const operation=signal?null:new AbortController(),currentSignal=signal??operation!.signal;if(operation)operations.current.add(operation);try{const value=await apiRequest<SourceCourseCheckView[]>(base,{signal:currentSignal});if(alive.current&&!currentSignal.aborted)setRows(value.filter(row=>(row.purpose??'check')===purpose));}finally{if(operation)operations.current.delete(operation);}},[base,course.permissions.manage]);
  React.useEffect(()=>{alive.current=true;scan();const request=new AbortController();operations.current.add(request);void load(request.signal).catch(error=>{if(!request.signal.aborted)setError(error.message);}).finally(()=>{if(!request.signal.aborted)setLoading(false);});const copies=()=>scan();window.addEventListener('storage',copies);return()=>{alive.current=false;request.abort();for(const op of operations.current)op.abort();previewRequest.current?.abort();window.removeEventListener('storage',copies);};},[load,scan]);
  const active=rows.some(row=>['queued','generating','cancelling'].includes(row.status));
  React.useEffect(()=>{if(!active)return;const request=new AbortController();let running=false;const timer=setInterval(()=>{if(running)return;running=true;void load(request.signal).catch(error=>{if(!request.signal.aborted)setError(error.message);}).finally(()=>running=false);},1800);return()=>{clearInterval(timer);request.abort();};},[active,load]);
  React.useEffect(()=>{const focus=()=>{if(!locked.current)void load().catch(()=>{});scan();};window.addEventListener('focus',focus);return()=>window.removeEventListener('focus',focus);},[load,scan]);
  React.useEffect(()=>{if(!dirty)return;const listener=(event:BeforeUnloadEvent)=>{event.preventDefault();};window.addEventListener('beforeunload',listener);return()=>window.removeEventListener('beforeunload',listener);},[dirty]);
  React.useEffect(()=>{if(!author||!content||!dirty)return;const key=checkLocalPrefix('draft',ownerId,localCourse)+JSON.stringify([author.view.id,author.contentFingerprint,checkDocumentSlot()]);ownDraft.current=key;
    try{localStorage.setItem(key,JSON.stringify({version:1,ownerId,courseId:localCourse,checkId:author.view.id,contentFingerprint:author.contentFingerprint,baseRevision:author.view.revision,content,at:new Date().toISOString()} satisfies CheckDraft));scan();}catch{setStorageWarning('本机存储不可用；当前稿只在本页保留，请先导出后离开。');}
  },[author,content,dirty,ownerId,localCourse,scan]);
  function retain(command:CheckCommand,key:string){try{localStorage.setItem(key,JSON.stringify(command));scan();}catch{setStorageWarning('原操作只在当前页保留。关闭或刷新前，请先核对是否已经保存成功。');setCommands([{key,value:command}]);}}
  function remove(key:string){try{localStorage.removeItem(key);scan();}catch{setCommands(current=>current.filter(copy=>copy.key!==key));}}
  async function execute(command:CheckCommand,key:string){
    if(locked.current)return;locked.current=true;setBusy(true);setError('');setNotice('');retain(command,key);const operation=new AbortController();operations.current.add(operation);
    const path=base+(command.kind==='prepare'?'/prepare':'/'+encodeURIComponent(command.checkId!)+(command.kind==='edit'?'/content':'/'+command.kind));
    try{const result=await apiRequest<SourceCourseCheckView|SourceCourseCheckAuthoring>(path,{method:command.kind==='edit'?'PATCH':'POST',body:JSON.stringify(command.body),signal:operation.signal});if(!alive.current||operation.signal.aborted)return;
      remove(key);ownCommand.current='';setAction(null);setAck(false);setWarnings(false);
      if(command.kind==='authoring'){const value=result as SourceCourseCheckAuthoring;if(!authorTrigger.current?.isConnected)authorTrigger.current=[...(panelElement.current?.querySelectorAll<HTMLElement>('[data-check-authoring]')??[])].find(element=>element.dataset.checkAuthoring===command.checkId)??null;setAuthor(value);setContent(structuredClone(value.content));}
      else if(command.kind==='edit'){const view=result as SourceCourseCheckView;if(author&&content){setAuthor({...author,view,content:structuredClone(command.body.content as SourceCourseCheckContent),contentFingerprint:view.contentFingerprint!,contentVersion:view.contentVersion!,historical:false,review:author.review?{...author.review,current:view.review?.current??false}:null});setContent(structuredClone(command.body.content as SourceCourseCheckContent));}
        try{const commandSlot=key.slice(checkLocalPrefix('command',ownerId,localCourse).length);for(const draft of readCheckCopies('draft',ownerId,localCourse)){const binding=JSON.parse(draft.key.slice(checkLocalPrefix('draft',ownerId,localCourse).length));if(binding[2]===commandSlot&&draft.value.checkId===command.checkId&&draft.value.contentFingerprint===command.body.contentFingerprint&&JSON.stringify(draft.value.content)===JSON.stringify(command.body.content))remove(draft.key);}}catch{/* Copies stay available if their slot cannot be verified. */}ownDraft.current='';}
      if(command.kind==='prepare')setPrepareOpen(false);setNotice(commandLabels[command.kind]+'已保存。'+(command.kind==='confirm'?'可从当前题组开始作答。':''));
      await load(operation.signal);if(!operation.signal.aborted)await onRefresh();
    }catch(caught){if(!alive.current||operation.signal.aborted)return;const failure=caught as Error;setError(failure.message);const definite=caught instanceof ApiRequestError&&[400,409,422].includes(caught.status);if(definite){retain({...command,status:'rejected'},key);await load(operation.signal).catch(()=>{});}}
    finally{operations.current.delete(operation);locked.current=false;if(alive.current&&!operation.signal.aborted)setBusy(false);}
  }
  function write(kind:CheckCommand['kind'],view:SourceCourseCheckView|null,body:Record<string,unknown>){if(busy||commands.length){setError('请先核对或处理保留的原操作，再发起新操作。');return;}const command:CheckCommand={version:1,ownerId,courseId:localCourse,checkId:view?.id??null,kind,body:{...body,requestKey:crypto.randomUUID()} as CheckCommand['body'],status:'pending',at:new Date().toISOString()},key=checkLocalPrefix('command',ownerId,localCourse)+checkDocumentSlot();ownCommand.current=key;void execute(command,key);}
  function read(view:SourceCourseCheckView){const trigger=document.activeElement;if(trigger instanceof HTMLElement&&!trigger.closest('.ws-dialog-layer'))authorTrigger.current=trigger;write('authoring',view,{expectedRevision:view.revision,contentFingerprint:view.contentFingerprint});}
  function compareLatest(){if(!author||!content)return;const view=rows.find(view=>view.id===author.view.id);if(!view){setError('当前版本暂不可读取，请先导出本机稿。');return;}setRecovery({version:1,ownerId,courseId:localCourse,checkId:author.view.id,contentFingerprint:author.contentFingerprint,baseRevision:author.view.revision,content:structuredClone(content),at:new Date().toISOString()});setAcceptNewBase(false);read(view);}
  function closeEditor(){if(busy)return;if(dirty){setCloseDraft(true);return;}setAuthor(null);setContent(null);setRecovery(null);}
  async function preflight(){if(previewing||busy)return;const operation=new AbortController();previewRequest.current?.abort();previewRequest.current=operation;setPreviewing(true);setError('');try{const value=await apiRequest<Preview>(base+'/preflight',{method:'POST',body:JSON.stringify({lessonIds:selection,modelId:models.modelId}),signal:operation.signal});if(alive.current&&!operation.signal.aborted)setPreview(value);}catch(error){if(!operation.signal.aborted)setError((error as Error).message);}finally{if(!operation.signal.aborted&&alive.current)setPreviewing(false);}}
  function invalidate(){previewRequest.current?.abort();setPreview(null);setPreviewing(false);}
  function href(checkId:string,lessonId:string,sessionId?:string){return withMaterialsReturn('/studio/classroom?'+copyCourseFilters(query,new URLSearchParams({sourceCourseId:course.id,sourceCheckId:checkId,lesson:lessonId,tab:'practice',returnPanel:copy.returnPanel,...(sessionId?{session:sessionId}:{}),...(course.studentId?{returnStudent:course.studentId,returnSubject:course.subject??'math'}:{})})),materialsReturn(new URLSearchParams(query).get('materialsReturn')));}
  const blocked=busy||commands.length>0;
  const budget=sourceCheckBudget(selection.length);
  return <section ref={panelElement} className="sc-check-panel" aria-label={copy.label} id={copy.anchor}>
    <header><div><small>{copy.eyebrow}</small><h2>{copy.heading}</h2><p>{copy.lead}</p></div>{course.permissions.manage&&course.status==='active'&&<button type="button" disabled={blocked||active} onClick={()=>{invalidate();setPrepareOpen(true);}}>{copy.prepare}</button>}</header>
    {storageWarning&&<p role="status">{storageWarning}</p>}{error&&<p className="sc-error" role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {commands.map(copy=><article className="sc-check-recovery" key={copy.key}><b>{commandLabels[copy.value.kind]} · {copy.value.status==='pending'?'结果尚未确认':'服务端拒绝了原参数'}</b><p>原请求与版本已保留。核对会重用原参数，不自动换成最新版本。</p><button disabled={busy} onClick={()=>void execute(copy.value,copy.key)}>按原参数核对操作</button>{copy.value.status==='rejected'&&<button disabled={busy} onClick={()=>{remove(copy.key);void load().catch(error=>setError(error.message));}}>保留稿件，释放已拒绝操作</button>}</article>)}
    {current?<article className="sc-check-current"><small>{copy.current} · {current.questionCount} QUESTIONS</small><h3>{current.title}</h3>
      <ul>{current.targets.map(target=>{
        const count=current.objectives.find(item=>item.lessonId===target.lessonId)?.total;
        return <li key={target.lessonId}>{target.title}{count!==undefined&&count<OBJECTIVE_ESTIMATE_MIN_ANSWERS&&
          <strong> · 仅 {count} 道题，仅供观察</strong>}</li>;
      })}</ul>
      <CourseLessonStatus value={current.activity} checkLabel={copy.status}/><Link className="sc-primary" href={href(current.checkId,current.lessonId,current.activity.practice.sessionId??undefined)}>{current.activity.practice.state==='answered'?copy.review:current.activity.practice.sessionId?copy.resume:copy.start}</Link><p>只说明本题组表现，不直接改变知识掌握结论。</p></article>:<p className="sc-check-empty">{journey&&journey!=='not_configured'&&journey.archived.length?'当前没有可新建课堂的核查题组，已有记录保留在下方。':copy.empty}</p>}
    {journey&&journey!=='not_configured'&&journey.archived.length>0&&<details><summary>保留的旧版核查（{journey.archived.length}）</summary>{journey.archived.map(session=><article key={session.sessionId}><h3>{session.title}</h3><p>{session.summary.answered}/{session.summary.total}题已作答 · 独立正确{session.summary.independentCorrect}题 · 需回看{session.summary.reviewQuestionIds.length}题</p><Link href={href(session.checkId,session.lessonId,session.sessionId)}>继续或复盘这份记录 →</Link></article>)}</details>}
    {course.permissions.manage&&<><p className="sc-check-author-notice">确认用于练习可保留未看答案的自测路径。“审阅答案并编辑”会记录当前版本的答案曝光。</p>{loading?<p role="status">正在读取题组候选…</p>:rows.length>0&&<details open={active||undefined}><summary>管理题组候选与版本（{rows.length}）</summary>{rows.map(view=><article className="sc-check-candidate" key={view.id}><header><div><small>{labels[view.status]} · {view.stage==='writing'?'出题':view.stage==='reviewing'?'复核':'已保存'}</small><h3>{view.title??copy.candidate}</h3><p>{view.modelName} · {view.targets.length}个目标{view.questionCount?' · '+view.questionCount+'题':''}</p></div><span>v{view.contentVersion??'—'}</span></header>{!view.courseCurrent&&<p>原课程版本已变化；保留这份历史，不发布到当前课程。</p>}{view.review&&<p>AI复核：{view.review.decision==='uncertain'?'仍有待核查问题':view.review.decision==='revised'?'提供过修订':'未报告问题'} · {view.review.issueCount}项 · {view.review.current?'针对当前稿':'针对旧稿'}</p>}
      {view.status==='ready'&&<Coverage targets={view.targets}/>}
      {view.status==='failed'&&<p>准备未完成。{modelTaskFailure(view.task?.errorCode) ??
        '请核对课程版本和所选目标，再使用原模型重试。'}</p>}
      <footer>
      {['queued','generating'].includes(view.status)&&<button disabled={blocked} onClick={()=>write('cancel',view,{expectedRevision:view.revision,generation:view.task!.generation,taskVersion:view.task!.version})}>取消这次准备</button>}
      {['failed','cancelled'].includes(view.status)&&view.courseCurrent&&<button disabled={blocked} onClick={()=>write('retry',view,{expectedRevision:view.revision,generation:view.task!.generation,taskVersion:view.task!.version})}>使用原模型重试</button>}
      {view.status==='ready'&&view.courseCurrent&&<button className="sc-primary" disabled={blocked} onClick={()=>{setAction({kind:'confirm',view});setAck(false);setWarnings(false);}}>确认用于练习</button>}
      {['ready','published','superseded','withdrawn'].includes(view.status)&&<button data-check-authoring={view.id} disabled={blocked} onClick={()=>read(view)}>审阅答案并编辑</button>}
      {view.status==='published'&&view.publication?.current&&<button disabled={blocked} onClick={()=>{setAction({kind:'withdraw',view});setAck(false);setWarnings(false);}}>撤回当前题组</button>}
    </footer></article>)}</details>}
    {drafts.length>0&&<details><summary>本机未保存题组稿（{drafts.length}）</summary><p>来自本账号的不同标签。恢复前会比较原版本，不自动覆盖服务端。</p>{drafts.map(copy=><article key={copy.key}><h3>{copy.value.content.title||'未命名本机稿'}</h3><small>{new Date(copy.value.at).toLocaleString('zh-CN')}</small><button disabled={blocked} onClick={()=>{const view=rows.find(row=>row.id===copy.value.checkId);if(!view){setError('请先读取当前题组候选，再恢复本机稿。');return;}setRecovery(copy.value);setAcceptNewBase(false);read(view);}}>打开并比较本机稿</button></article>)}</details>}
    </>}
    {prepareOpen&&<WorkspaceDialog onClose={()=>{previewRequest.current?.abort();setPrepareOpen(false);}} busy={busy}>
      <section className="sc-check-dialog" role="dialog" aria-modal="true" aria-labelledby="sc-check-prepare-title">
        <header><small>CHECK PREPARATION</small><h2 id="sc-check-prepare-title">{copy.dialog}</h2>
          <button disabled={busy} onClick={()=>{invalidate();setPrepareOpen(false);}}>关闭核查准备</button>
        </header>
        <p>建议先选 1～2 个课时目标，最多可准备 {budget.maxTargets} 个。题组共 4～{budget.maxQuestions} 题，每题最多对应 {budget.targetsPerQuestion} 个目标。</p>
        <fieldset disabled={busy||previewing}>
          <legend>核查目标</legend>
          {course.lessons.map(lesson=><label key={lesson.id}>
            <input type="checkbox" checked={selection.includes(lesson.id)} disabled={!selection.includes(lesson.id)&&selection.length>=6}
              onChange={()=>{invalidate();setSelection(current=>current.includes(lesson.id)?current.filter(id=>id!==lesson.id):[...current,lesson.id]);}}/>
            <span>{lesson.title}<small>{lesson.objective}</small></span>
          </label>)}
          <XiaojiuModelPicker error={models.error} onRetry={models.reload} catalog={models.catalog} value={models.modelId}
            onChange={id=>{invalidate();models.setModelId(id);}}/>
        </fieldset>
        {!budget.feasible&&<p role="alert">
          已选 {selection.length} 个目标，各需 {budget.minimumPerTarget} 道题，共需 {budget.required} 次目标覆盖，题组最多只提供 {budget.available} 次。请分两组，每组先选 3 个目标。
        </p>}
        {preview&&<section className="sc-check-preflight" role="status">
          <h3>{preview.valid?'完整输入已核对':'目前无法准备'}</h3>
          <p>{preview.modelName} · {selection.length}个目标 · {preview.contextCharacters??'—'}/{preview.maxContextCharacters}字</p>
          <p>本次未覆盖{course.lessons.length-selection.length}个课时。</p>
          {preview.valid&&<p>本次至少需要 {budget.minimumQuestions} 道题。每个目标需有 {budget.minimumPerTarget} 道不同的题供独立作答，题量不足时仅供观察。</p>}
          {preview.errorCode==='source_check_context_over_budget'&&<p>{preview.suggestedLessonIds?.length?
            '原文超过完整输入预算，请减少选择。':'请改选来源较短的课时，或先将资料编排为更小课时。'}</p>}
          {preview.errorCode&&!['source_check_context_over_budget','source_check_target_budget'].includes(preview.errorCode)&&
            <p>课程目标或引用原文无法核对，请刷新课程后重新选择。</p>}
          {!!preview.suggestedLessonIds?.length&&<button disabled={busy||previewing} onClick={()=>{
            invalidate();setSelection(preview.suggestedLessonIds);
          }}>只保留前 {preview.suggestedLessonIds.length} 个已选目标</button>}
          {!preview.available&&<p>模型服务当前不可用。</p>}
        </section>}
        {error&&<p role="alert">{error}</p>}
        <footer>
          <button disabled={busy||previewing||selection.length<1} onClick={()=>void preflight()}>{previewing?'正在核对完整输入…':'预览核查范围'}</button>
          <button className="sc-primary" disabled={blocked||!budget.feasible||!preview?.valid||!preview.available||
            preview.courseRevision!==course.revision||preview.courseFingerprint!==course.fingerprint}
            onClick={()=>write('prepare',null,{expectedRevision:preview!.courseRevision,courseFingerprint:preview!.courseFingerprint,
              lessonIds:selection,modelId:preview!.modelId,...(purpose==='baseline'?{purpose}:{})})}>准备这份题组</button>
        </footer>
      </section>
    </WorkspaceDialog>}
    {action&&<WorkspaceDialog onClose={()=>setAction(null)} busy={busy}><section className="sc-check-dialog" role="dialog" aria-modal="true" aria-labelledby="sc-check-confirm-title"><header><h2 id="sc-check-confirm-title">{action.kind==='confirm'?'将题组用于练习':'撤回当前题组'}</h2><button disabled={busy} onClick={()=>setAction(null)}>关闭发布确认</button></header><h3>{action.view.title}</h3>
      {action.kind==='confirm'&&<Coverage targets={action.view.targets}/>}
      <p>{action.kind==='confirm'?'这份AI题组仍待内容审核。确认本身不会展开答案，发布后可开始独立作答；原题组及已有首答继续保留。':'撤回后不能新建这份题组的课堂，已有作答和冻结原文继续保留。'}</p><label><input type="checkbox" checked={ack} onChange={event=>setAck(event.target.checked)}/>{action.kind==='confirm'?'同意将这份待审核题组用于练习':'我已了解撤回的影响'}</label>{action.kind==='confirm'&&(!action.view.review?.current||action.view.review.decision==='uncertain')&&<label><input type="checkbox" checked={warnings} onChange={event=>setWarnings(event.target.checked)}/>我已了解AI仍有待核查问题或原审稿已过期，不把本次练习当作正式测量</label>}{error&&<p role="alert">{error}</p>}<footer><button className="sc-primary" disabled={blocked||!ack||action.kind==='confirm'&&(!action.view.review?.current||action.view.review.decision==='uncertain')&&!warnings} onClick={()=>write(action.kind,action.view,{expectedRevision:action.view.revision,contentFingerprint:action.view.contentFingerprint,publicationRevision:action.view.publication?.revision??0,...(action.kind==='confirm'?{acknowledgeGeneratedContent:true,acknowledgeReviewWarnings:warnings}:{})})}>{action.kind==='confirm'?'确认用于练习':'确认撤回题组'}</button></footer></section></WorkspaceDialog>}
    {author&&content&&<WorkspaceDialog onClose={closeEditor} busy={busy} returnFocus={authorTrigger.current}><section className="sc-check-dialog sc-check-editor-dialog" role="dialog" aria-modal="true" aria-label="核查题组完整审阅">
      {error&&<p className="sc-error" role="alert">{error}</p>}{commands.length>0&&<div className="sc-check-recovery"><p>有原操作等待核对，当前编辑稿继续保留。</p>{commands.map(copy=><div key={copy.key}><button disabled={busy} onClick={()=>void execute(copy.value,copy.key)}>按原参数核对操作</button>{copy.value.status==='rejected'&&<button disabled={busy} onClick={()=>remove(copy.key)}>保留稿件，释放已拒绝操作</button>}</div>)}</div>}
      {error&&!commands.length&&dirty&&<button disabled={busy} onClick={compareLatest}>读取当前版本并比较本机稿</button>}
      {recovery&&<section className="sc-check-recovery"><h3>比较本机稿与当前保存稿</h3><p>{recovery.contentFingerprint===author.contentFingerprint?'本机稿基于当前内容版本。':'本机稿基于另一个内容版本；请先比较，再决定是否以当前版本为基础保存。'}</p><details><summary>查看本机稿</summary><CheckManuscript content={recovery.content} targets={author.view.targets} sources={author.sources}/></details>{recovery.contentFingerprint!==author.contentFingerprint&&<label><input type="checkbox" checked={acceptNewBase} onChange={event=>setAcceptNewBase(event.target.checked)}/>我已比较版本，明确将这份本机稿作为当前候选的新修改</label>}<button disabled={busy||author.historical||!author.view.courseCurrent||author.view.status!=='ready'||recovery.contentFingerprint!==author.contentFingerprint&&!acceptNewBase} onClick={()=>{setContent(structuredClone(recovery.content));setRecovery(null);}}>恢复这份本机稿</button><button onClick={()=>setRecovery(null)}>继续使用服务端稿</button></section>}
      <SourceCheckEditor author={author} content={content} busy={busy} pending={commands.length>0} dirty={dirty} onChange={setContent} onClose={closeEditor} onSave={()=>write('edit',author.view,{expectedRevision:author.view.revision,contentFingerprint:author.contentFingerprint,content})}/>
    </section></WorkspaceDialog>}
    {closeDraft&&<WorkspaceDialog onClose={()=>setCloseDraft(false)}><section className="sc-check-dialog" role="dialog" aria-modal="true" aria-labelledby="sc-check-leave-title"><h2 id="sc-check-leave-title">保留这份未保存稿</h2><p>保留在本机后可从本账号的“本机未保存题组稿”继续比较；存储不可用时请先导出。</p><footer><button onClick={()=>setCloseDraft(false)}>继续编辑</button><button disabled={Boolean(storageWarning)} onClick={()=>{setCloseDraft(false);setAuthor(null);setContent(null);setRecovery(null);}}>保留本机稿并关闭</button><button onClick={()=>{if(ownDraft.current)remove(ownDraft.current);ownDraft.current='';setCloseDraft(false);setAuthor(null);setContent(null);setRecovery(null);}}>放弃本页修改</button></footer></section></WorkspaceDialog>}
  </section>;
}
