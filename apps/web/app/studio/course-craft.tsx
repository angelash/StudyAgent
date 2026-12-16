'use client';
import * as React from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type { CourseCraftAnswer, CourseCraftView, SourceCourseView, StudioSubject, XiaojiuModelCatalog } from '@study-agent/contracts';
import { ApiRequestError } from '../../lib/api';
import { modelTaskFailure, taskErrorText, taskRequest } from '../../lib/model-task-feedback';
import { craftCommandRun, craftPath, readCraftCommand, refusedCourseWrite, type CraftCommand } from '../../lib/course-craft-recovery';
import { courseCraftHref } from '../../lib/course-craft-navigation';
import { modelInDirectory, verifyPlatformModel, XiaojiuModelPicker } from '../../components/xiaojiu-model-picker';
import { ProjectReceipt } from '../../components/project-receipt';
import { useTeachingConnection } from '../../components/teaching-connection';
import { teachingProject } from '../../lib/teaching-project';
import { BlueprintEditor } from './course-craft-blueprint';
import { CraftDelivery, LessonProgress } from './course-craft-delivery';
import './course-craft.css';

type Props={actorId:string;studentId:string;subject:StudioSubject;prompt:string;setPrompt:(value:string)=>void;
  catalog:XiaojiuModelCatalog|null;modelId:string;setModelId:(value:string)=>void;modelError:string;reloadModels:()=>Promise<void>;onAsk:()=>void;onAdvanced:()=>void};
const stateNames:Record<CourseCraftView['status'],string>={
  queued:'已收到主题，等待开始',researching:'正在检索课程大纲与学习来源',questioning:'正在整理目标与必要问题',
  awaiting_answers:'等待你的回答',awaiting_blueprint:'课程蓝图已生成，等待确认',building:'正在编排和编写课程',
  lesson_ready: '本节已复核，等待你的决定',
  completed:'课程已生成',failed:'生成失败',cancelled:'已停止生成'
};
const pendingStates=['queued','researching','questioning','building'];
const pairingNote = '继续生成需要建课时的教学配对。若已更换或重新配对，请另起一个学习主题。';
function topicRun(run: CourseCraftView) {
  return run.sourceMode === 'topic' || run.sources.some(source => source.kind === 'user_topic');
}
function stateLabel(run: CourseCraftView) {
  if (run.errorCode === 'assistant_portal_uncertain') return '结果待核对';
  return run.status === 'researching' && topicRun(run) ? '正在整理你的课程主题' : stateNames[run.status];
}
function heading(run: CourseCraftView) {
  if (run.status === 'awaiting_blueprint' && run.blueprint && run.title === run.blueprint.title) return '请核对课程蓝图';
  if (run.title?.trim()) return run.title;
  return ['queued', 'researching', 'questioning'].includes(run.status) ? '正在理解你的学习目标' : run.prompt;
}
export function CourseCraftWorkspace(props:Props){return <CourseCraftConversation key={JSON.stringify([props.actorId,props.studentId,props.studentId?props.subject:null])} {...props}/>;}
function CourseCraftConversation({actorId,studentId,subject,prompt,setPrompt,catalog,modelId,setModelId,modelError,reloadModels,onAsk,onAdvanced}:Props){
  const teaching = useTeachingConnection(actorId, 'course', { catalog, modelId, setModelId, reload: reloadModels });
  const [sourceMode, setSourceMode] = React.useState<'topic' | 'search'>('topic');
  const params=useSearchParams(),linked=params.get('craft');
  const [run,setRun]=React.useState<CourseCraftView|null>(null),[history,setHistory]=React.useState<CourseCraftView[]>([]),[course,setCourse]=React.useState<SourceCourseView|null>(null);
  const [answers,setAnswers]=React.useState<Record<string,{selected:string[];text:string;skipped:boolean}>>({}),[scale,setScale]=React.useState<CourseCraftAnswer['scale']>('standard');
  const [singleLesson, setSingleLesson] = React.useState(false);
  const [busy,setBusy]=React.useState(false),[error,setError]=React.useState(''),[refresh,setRefresh]=React.useState(0);
  const generation=React.useRef(0),operation=React.useRef<AbortController|null>(null),runId=React.useRef<string|null>(linked);
  const [pending,setPending]=React.useState<CraftCommand|null>(null);
  const [restoreAttempt, setRestoreAttempt] = React.useState(0);
  const [originalScope, setOriginalScope] = React.useState<{ id: string; href: string; self: boolean } | null>(null);
  const recovery = originalScope?.id === linked ? originalScope : null;
  const blocked=busy||Boolean(pending);
  const storageKey='study.course-craft.pending:'+JSON.stringify([actorId,studentId,studentId?subject:null]);
  const localDraft=React.useRef<string|null>(null);
  React.useEffect(() => {
    if (!run?.id || run.status !== 'awaiting_answers') { localDraft.current = null; return; }
    const key = storageKey + ':answers:' + run.id;
    let selected = run.scale ?? 'standard';
    try {
      const saved = localStorage.getItem(key);
      if (saved) {
        const parsed = JSON.parse(saved);
        setAnswers(parsed.answers ?? {});
        if (run.scale !== 'single' && ['single','brief','standard','deep'].includes(parsed.scale)) selected = parsed.scale;
      }
    } catch { /* The current run remains authoritative. */ }
    setScale(selected);
    localDraft.current = key;
  }, [run?.id, run?.status, run?.scale, storageKey]);
  React.useEffect(()=>{if(!run?.id||localDraft.current!==storageKey+':answers:'+run.id)return;try{localStorage.setItem(localDraft.current,JSON.stringify({answers,scale}));}catch{}},[answers,scale,run?.id,storageKey]);
  const scope:Record<string,string>=studentId?{studentId,subject}:{};
  const sourceScope:Record<string,string> = studentId ? scope : { courseScope: 'adult' };
  function route(id: string | null) {
    runId.current = id;
    window.history.replaceState(null, '', courseCraftHref(studentId, subject, id));
  }
  function accept(value:CourseCraftView){runId.current=value.id;setRun(value);setHistory(current=>[value,...current.filter(v=>v.id!==value.id)]);}
  React.useEffect(()=>{const controller=new AbortController(),epoch=++generation.current;operation.current?.abort();operation.current=null;setBusy(false);setRun(null);setCourse(null);setAnswers({});setError('');runId.current=linked;
    setOriginalScope(null);
    let saved:CraftCommand|null=null;
    try{saved=readCraftCommand(localStorage.getItem(storageKey),studentId,subject);}catch{}
    setPending(saved);
    if(saved?.path===craftPath&&!prompt)setPrompt(String(saved.body.prompt));
    if (saved?.path === craftPath) setSingleLesson(saved.body.scale === 'single');
    const historyScope = new URLSearchParams(studentId ? { studentId, subject } : { audience: 'self' });
    void taskRequest<CourseCraftView[]>('/learning/course-craft?' + historyScope, { signal: controller.signal }).then(list => {
      if (epoch !== generation.current) return;
      setHistory(list.filter(v => v.studentId === (studentId || null) && (!studentId || v.subject === subject)));
    }).catch(caught => { if (!controller.signal.aborted) setError(taskErrorText(caught)); });
    if (linked) {
      if (!/^[a-zA-Z0-9_-]{1,180}$/.test(linked) || new Set(params.getAll('craft')).size !== 1) {
        setError('生成记录链接无效，请从最近的课程生成记录打开。');
      } else void taskRequest<CourseCraftView>(craftPath + '/' + encodeURIComponent(linked), {
        signal: controller.signal, headers: { 'X-Study-Actor': actorId }
      }).then(value => {
        if (epoch !== generation.current || runId.current !== linked) return;
        if (value.id !== linked || (value.studentId === null ? value.subject !== null : !value.studentId || !value.subject))
          throw Error('生成记录与链接不一致，请从最近的课程生成记录打开。');
        const href = courseCraftHref(value.studentId, value.subject, linked);
        if (value.studentId !== (studentId || null) || studentId && value.subject !== subject) {
          // Only the owner-checked GET may produce this link. Do not switch profiles or expose the task here.
          setOriginalScope({ id: linked, href, self: !value.studentId });
          return;
        }
        if (window.location.pathname + window.location.search !== href) route(linked);
        accept(value);
        setScale(value.scale ?? 'standard');
        if (saved?.path !== craftPath) setSingleLesson(value.scale === 'single');
        if (value.answers) setAnswers(Object.fromEntries(value.answers.map(a => [a.questionId, a])));
      }).catch(caught => {
        if (!controller.signal.aborted && runId.current === linked) setError(taskErrorText(caught));
      });
    }
    return()=>{controller.abort();operation.current?.abort();generation.current++;};
  },[linked,actorId,studentId,subject,storageKey,restoreAttempt]);
  React.useEffect(() => {
    if (!(studentId && run?.status === 'awaiting_blueprint') && run?.status !== 'lesson_ready') return;
    const restore = () => {
      if (document.visibilityState === 'visible' && !operation.current) {
        setRun(current => current ? { ...current, blueprint: undefined, preview: undefined } : null);
        setRefresh(v => v + 1);
      }
    };
    document.addEventListener('visibilitychange', restore);
    return () => document.removeEventListener('visibilitychange', restore);
  }, [studentId, run?.status]);
  const needsAttention = run?.status === 'failed' || run?.status === 'cancelled';
  const conversation = React.useRef<HTMLElement>(null);
  const scopeNotice = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const target = recovery ? scopeNotice.current : conversation.current;
    if (target) target.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, [run?.id, needsAttention, recovery]);
  React.useEffect(()=>{if(!run?.id)return;const id=run.id,controller=new AbortController(),epoch=generation.current;let timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{try{
      const current=await taskRequest<CourseCraftView>('/learning/course-craft/'+encodeURIComponent(id),{signal:controller.signal});
      if(controller.signal.aborted||epoch!==generation.current||runId.current!==id)return;
      if(current.id!==id||current.studentId!==(studentId||null)||studentId&&current.subject!==subject)
        throw Error('请从原学习范围读取生成记录。');
      accept(current);
      if(current.courseId){
        const result=await taskRequest<SourceCourseView>('/learning/source-courses/'+encodeURIComponent(current.courseId)+
          (current.status==='completed'?'':'/progress'),{signal:controller.signal});
        if(controller.signal.aborted||epoch!==generation.current||runId.current!==id)return;
        if(result.id!==current.courseId||result.studentId!==current.studentId||result.subject!==current.subject)
          throw Error('课程与当前生成记录不一致，请重新读取进度。');
        setCourse(result);
      }
      if(pendingStates.includes(current.status))timer=setTimeout(()=>void poll(),1500);
    } catch (caught) {
      if (controller.signal.aborted || epoch !== generation.current) return;
      if (caught instanceof ApiRequestError && [401,403,404].includes(caught.status)) {
        setRun(null); setCourse(null); setHistory([]);
      }
      setError(taskErrorText(caught));
    }};void poll();return()=>{controller.abort();clearTimeout(timer);};
  },[run?.id,run?.status,refresh]);
  function remember(command:CraftCommand|null){
    setPending(command);
    try{
      if(command)localStorage.setItem(storageKey,JSON.stringify(command));
      else localStorage.removeItem(storageKey);
    }catch{/* In-memory replay still works without browser storage. */}
  }
  async function send(path:string,body:Record<string,unknown>,replay=false){
    if(operation.current||pending&&!replay)return;
    if(path !== craftPath && projectUncertain) return;
    const project = (path === craftPath ? body.modelId : run?.modelId) === teachingProject;
    const controller=new AbortController(),epoch=generation.current;
    operation.current=controller;setBusy(true);setError('');
    let headers: Record<string,string> = { 'X-Study-Actor': actorId };
    let prepared = false;
    try {
      if (!project && !replay && (path === craftPath || path.endsWith('/retry'))) {
        await verifyPlatformModel(actorId, String(path === craftPath ? body.modelId : run?.modelId));
        if (epoch !== generation.current || controller.signal.aborted) return;
      }
      if (project && !path.endsWith('/cancel')) {
        const action = path === craftPath ? (body.scale === 'single' ? '创建单节课' : '创建主题课程')
          : path.endsWith('/answers') ? '提交偏好并生成蓝图'
          : path.endsWith('/outline-revision') ? (body.action === 'undo' ? '撤销上次蓝图调整' : '修改课程蓝图')
          : path.endsWith('/retry') ? '请先在小九核对上次进度，再重试生成'
          : path.endsWith('/adopt-lesson') ? '采用已复核的这一节并创建课堂'
          : path.endsWith('/continue') ? (body.scope === 'next' ? '生成下一课' : '生成剩余全部课程')
          : body.delivery === 'first' ? '按蓝图先生成第一节' : '按蓝图生成课程详情';
        const requested = path === craftPath ? body.desktopModelId : run?.desktopModelId;
        await teaching.verifyProjectModel(typeof requested === 'string' ? requested : '');
        if (epoch !== generation.current || controller.signal.aborted) return;
        const topicOnly = path === craftPath ? body.sourceMode === 'topic' : run && topicRun(run);
        const source = topicOnly ? '仅用我的主题，不联网检索。' : '允许使用主题关键词联网检索公开资料。';
        const selection = path === craftPath ? body.desktopModelId ?? '跟随小九桌面' : run?.modelName;
        const grant = teaching.authorize(`模型 ${selection}\n${source}\n` + String(path === craftPath ? body.prompt : run?.prompt),
          replay ? '按原请求核对，若未受理将重新提交 · ' + action : action);
        if (!grant) return;
        headers = grant;
      }
      prepared = true;
    } catch (error) {
      if (epoch === generation.current) { setError(taskErrorText(error)); if (!project) void reloadModels(); }
      return;
    } finally {
      if (!prepared && operation.current === controller) { operation.current = null; setBusy(false); }
    }
    const command={path,body};
    remember(command);
    try{
      const result=await taskRequest<CourseCraftView>(path,{method:'POST',body:JSON.stringify(body),
        signal:controller.signal,headers});
      if(epoch!==generation.current)return;
      const expected=craftCommandRun(command);
      if(!result?.id||result.studentId!==(studentId||null)||studentId&&result.subject!==subject||
        expected&&result.id!==expected||!expected&&result.prompt!==body.prompt)throw Error('回执与原请求不一致');
      remember(null);accept(result);route(result.id);setRefresh(v=>v+1);
    }
    catch(caught){
      if(epoch!==generation.current)return;
      if(refusedCourseWrite(caught,path)){
        remember(null);
        if (caught instanceof ApiRequestError && [401,403,404].includes(caught.status)) {
          setRun(null); setCourse(null); setHistory([]);
        } else if (caught instanceof ApiRequestError && caught.status === 409 && (run?.blueprint || run?.preview)) {
          setRun({ ...run, blueprint: undefined, preview: undefined }); setRefresh(v => v + 1);
        }
        const accessChanged = project && path !== craftPath && caught instanceof ApiRequestError && caught.status === 403;
        const reason=taskErrorText(caught) + (accessChanged ? pairingNote : '');
        setError(path===craftPath?'建课请求未受理，主题已保留。'+reason:reason);
      }else{
        setError('暂时无法确认请求是否已受理。请用同一请求恢复，避免重复建课。');
      }
    }
    finally{if(operation.current===controller){operation.current=null;if(epoch===generation.current)setBusy(false);}}
  }
  function start(event:React.FormEvent){
    event.preventDefault();
    if(!prompt.trim()||!teaching.canSend||blocked)return;
    void send(craftPath,{prompt:prompt.trim(),modelId:teaching.modelId,
      ...(singleLesson ? { scale: 'single' } : {}),
      ...(teaching.selected ? { sourceMode, desktopModelId: teaching.desktopModelId } : {}),...scope,requestKey:crypto.randomUUID()});
  }
  function replay(){
    if(!pending||busy)return;
    const expected=craftCommandRun(pending);
    if(expected&&run?.id!==expected){
      if (linked===expected) setRestoreAttempt(v=>v+1); else route(expected);
      return;
    }
    void send(pending.path,pending.body,true);
  }
  function submitAnswers(skipAll = false) {
    if (!run) return;
    const empty = { selected: [], text: '', skipped: true };
    const response = run.questions.map(question => ({
      questionId: question.id, ...(skipAll ? empty : answers[question.id] ?? empty)
    }));
    void send(craftPath + '/' + run.id + '/answers', {
      expectedRevision: run.revision, requestKey: crypto.randomUUID(),
      scale: run.scale === 'single' ? 'single' : scale, answers: response
    });
  }
  function control(action:'cancel'|'retry'){if(run)void send('/learning/course-craft/'+run.id+'/'+action,{expectedRevision:run.revision,requestKey:crypto.randomUUID()});}
  function choice(questionId:string,optionId:string,single:boolean){setAnswers(current=>{const prior=current[questionId]??{selected:[],text:'',skipped:false};return{...current,[questionId]:{...prior,skipped:false,selected:single?[optionId]:prior.selected.includes(optionId)?prior.selected.filter(v=>v!==optionId):[...prior.selected,optionId]}};});}
  const linkedCourse = run?.courseId && run.courseId === course?.id ? course : null;
  const remaining=linkedCourse?.generation;
  const task = linkedCourse?.task;
  const projectUncertain = run?.errorCode === 'assistant_portal_uncertain' || task?.errorCode === 'assistant_portal_uncertain';
  const staleReceipt = projectUncertain && pending && craftCommandRun(pending) === run?.id;
  const failure = modelTaskFailure(run?.errorCode) ?? modelTaskFailure(task?.state==='failed'?task.errorCode:null);
  const rejectedGateway = run?.status === 'failed' && run.modelId !== teachingProject &&
    ['gateway_client', 'gateway_model'].includes(run.errorCode ?? task?.errorCode ?? '');
  const unavailable = rejectedGateway && !modelInDirectory(catalog, run.modelId);
  function reuseTopic() {
    if (!run || blocked || !teaching.ready) return;
    if (prompt.trim() && prompt.trim() !== run.prompt && !window.confirm('要用原主题替换输入框中的内容吗？')) return;
    teaching.setModelId(teachingProject);
    setSourceMode('topic');
    setPrompt(run.prompt);
    setRun(null);
    route(null);
    document.querySelector<HTMLTextAreaElement>('.sa-composer textarea')?.focus();
  }
  return <div className="sa-craft-workspace">
    <form className="sa-composer" onSubmit={start}>
      <fieldset className="sa-craft-paths" disabled={blocked} aria-label="选择学习方式">
        <button type="button" aria-pressed={!singleLesson} onClick={() => setSingleLesson(false)}>整门课</button>
        <button type="button" aria-pressed={singleLesson} onClick={() => setSingleLesson(true)}>单节课</button>
        <button type="button" onClick={onAsk}>讲一个问题</button>
        <small>{singleLesson ? '围绕一个目标讲一节，含练习与复核。' :
          /[?？]|^(为什么|怎么|求解)/.test(prompt.trim()) ? '想先弄懂这一题？选「讲一个问题」，也可继续建课。'
            : '先看蓝图，再选逐节生成或一次生成。'}</small>
      </fieldset>
      <textarea aria-label="课程主题" maxLength={2000} value={prompt} onChange={event=>setPrompt(event.target.value)} rows={3} placeholder="例如：小学数学六年级上学期"/>
      {teaching.selected && <fieldset className="teaching-source" disabled={blocked}>
        <legend>小九建课依据</legend>
        <label><input type="radio" name="teaching-source" checked={sourceMode === 'topic'} onChange={() => setSourceMode('topic')}/>
          仅用我的主题（不联网检索）<small>推荐</small></label>
        <label><input type="radio" name="teaching-source" checked={sourceMode === 'search'} onChange={() => setSourceMode('search')}/>
          用主题关键词联网检索公开资料</label>
      </fieldset>}
      <div><Link className="sa-craft-materials" href={'/studio/source-courses?'+new URLSearchParams({new:'1',fromCraft:'1',...sourceScope})}>＋ 资料</Link>
        <button type="button" onClick={onAdvanced}>高级课程蓝图</button><span className="sa-spacer"/>
        <XiaojiuModelPicker catalog={teaching.catalog} value={teaching.modelId} onChange={teaching.setModelId} error={modelError}
          onRetry={reloadModels} compact disabled={blocked}/>
        <button type="submit" aria-label="创建课程" disabled={blocked||!prompt.trim()||!teaching.canSend||Boolean(run&&pendingStates.includes(run.status))}>{busy?'…':'↑'}</button>
      </div>
    </form>
    {teaching.panel}
    {recovery && <div className="sa-craft-error" ref={scopeNotice} role="alert">
      <p>这次生成属于{recovery.self ? '本人独立学习' : '其他学习档案或学科'}。切回原范围后可查看进度。</p>
      <Link href={recovery.href}>{recovery.self ? '切回本人并打开原任务' : '切回原档案和学科并打开任务'}</Link>
    </div>}
    {(error||pending&&!busy)&&<div className="sa-craft-error" role="alert">
      <p>{staleReceipt ? '原任务结果待核对，已停止恢复。清除浏览器里的待办不会删除课程记录。'
        : error||'上次请求尚待核对。请用同一请求恢复，避免重复建课。'}</p>
      {staleReceipt ? <button disabled={busy} onClick={() => { remember(null); setError(''); }}>清除待办</button>
        : pending&&<button disabled={busy} onClick={replay}>
        {craftCommandRun(pending)&&craftCommandRun(pending)!==run?.id?'打开原生成记录':'用同一请求恢复'}
      </button>}
      {!pending&&run&&<button disabled={busy} onClick={()=>{setError('');setRefresh(v=>v+1);}}>刷新已保存进度</button>}
      {!pending&&!run&&<button disabled={busy} onClick={()=>setRestoreAttempt(v=>v+1)}>重新读取生成记录</button>}
    </div>}
    {pending&&!busy&&pending.path===craftPath&&pending.body.prompt!==prompt.trim()&&
      <p>将按原主题「{String(pending.body.prompt)}」恢复，当前编辑的主题不会随这次请求发送。</p>}
    {run && <section ref={conversation} className="sa-craft-conversation" aria-label="AI课程生成会话">
      {heading(run) !== run.prompt && !needsAttention && <p className="sa-craft-user">{run.prompt}</p>}
      <header><div><small>{run.modelName}</small><h2>{heading(run)}</h2></div>
        <span role="status" data-attention={needsAttention}>{projectUncertain ? '结果待核对' : stateLabel(run)}</span>
      </header>
      {needsAttention && <div className="sa-craft-recovery">
        {projectUncertain ? <p role="alert">{modelTaskFailure('assistant_portal_uncertain')}</p>
          : run.status === 'failed' && <p role="alert">{failure ?? run.error ?? '请从已保存进度重试。'}</p>}
        {remaining && <p>已编写 {remaining.draftedLessons} / {remaining.plannedLessons ?? '—'} 节 · 已复核 {remaining.reviewedLessons} 节</p>}
        {unavailable && <p>原模型当前不可用。恢复授权后可刷新再重试。</p>}
        <div>
          {!projectUncertain && <button className="sa-craft-primary" disabled={blocked || unavailable}
            onClick={() => control('retry')}>从已保存进度重试</button>}
          {unavailable && <button disabled={blocked} onClick={() => void reloadModels()}>刷新原模型状态</button>}
          {rejectedGateway && teaching.ready && <button disabled={blocked} onClick={reuseTopic}>用小九项目重新填写原主题</button>}
        </div>
      </div>}
      <ProjectReceipt receipt={run.projectReceipt} latest/>
      {needsAttention && heading(run) !== run.prompt && <p className="sa-craft-user">{run.prompt}</p>}
      <ol className="sa-craft-stages" aria-label="课程生成进度">
        <li data-done={run.sources.length>0}>{topicRun(run) ? '整理课程主题' : '检索课程依据'}</li>
        <li data-done={Boolean(run.answers)}>确认基础与偏好</li>
        <li data-done={Boolean(run.blueprint && !run.blueprint.needsReplan || remaining?.plannedLessons && run.status !== 'awaiting_blueprint')}>编排蓝图</li>
        <li data-done={run.status==='completed'}>逐课编写与复核</li>
      </ol>
      {topicRun(run) ? <p>本课仅依据你提供的主题和学习目标生成，未联网检索，也未核对教材。</p>
        : run.sources.length > 0 && <details className="sa-craft-sources">
        <summary>网络检索 · {run.sources.length} 个来源</summary><p>下面为本次检索摘要，可打开来源核对。</p>
        {run.sources.map(source => source.url && <article key={source.url}>
          <a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}
            <small>{new URL(source.url).hostname} · 检索于 {new Date(source.retrievedAt).toLocaleString('zh-CN')}</small>
          </a><p>{source.content}</p>
        </article>)}
      </details>}
      {run.overview && !(run.status === 'awaiting_blueprint' && run.blueprint?.overview === run.overview) && <p>{run.overview}</p>}
      {run.status==='awaiting_answers'&&<form onSubmit={event=>{event.preventDefault();submitAnswers();}}><p className="sa-craft-intro">选择学习偏好，跳过则按默认安排。</p>{run.questions.map(question=><fieldset key={question.id} disabled={blocked}><legend>{question.title}<small>{question.kind==='multiple'?'可多选':question.kind==='single'?'单选':'补充说明'}</small></legend><div className="sa-craft-options">{question.options.map(option=><label key={option.id} data-selected={answers[question.id]?.selected.includes(option.id)??false}><input type={question.kind==='single'?'radio':'checkbox'} name={question.id} checked={answers[question.id]?.selected.includes(option.id)??false} onChange={()=>choice(question.id,option.id,question.kind==='single')}/>{option.label}</label>)}</div><input className="sa-craft-other" aria-label={'补充：'+question.title} placeholder="其他情况，也可以直接告诉我" maxLength={1000} value={answers[question.id]?.text??''} onChange={event=>setAnswers(current=>({...current,[question.id]:{selected:current[question.id]?.selected??[],text:event.target.value,skipped:false}}))}/><button type="button" aria-pressed={answers[question.id]?.skipped??false} onClick={()=>setAnswers(current=>({...current,[question.id]:{selected:[],text:'',skipped:true}}))}>跳过这一项</button></fieldset>)}
        {run.scale === 'single' ? <p>本次只生成一节课，跳过问题也会保留这个选择。</p> :
          <fieldset disabled={blocked}>
            <legend>你希望这门课的规模是怎样的？</legend>
            <div className="sa-craft-options">
              {([['single','单节课','1 节'],['brief','轻量概览','约12～20节课'],['standard','标准','约30～50节课'],['deep','系统学习','约50～60节课']] as const)
                .map(([value,label,note]) => <label key={value} data-selected={scale===value}>
                  <input type="radio" name="course-scale" checked={scale===value} onChange={() => setScale(value)}/>
                  <span>{label}<small>{note}</small></span>
                </label>)}
            </div>
          </fieldset>}
        <footer>
          <button type="button" disabled={blocked} onClick={() => submitAnswers(true)}>跳过，用默认答案</button>
          <button className="sa-craft-primary" type="submit" disabled={blocked}>{busy ? '正在发送…' : '开始生成课程'}</button>
        </footer>
      </form>}
      {run.status === 'awaiting_blueprint' && run.blueprint?.needsReplan && <section className="sa-craft-blueprint" aria-label="核对学习范围">
        <h3>{run.blueprint.title}</h3><p>{run.blueprint.overview}请按现在的已学范围再生成一份蓝图，再决定是否开始编写。</p>
        <button disabled={blocked} onClick={() => void send('/learning/course-craft/' + run.id + '/outline-revision', {
          expectedRevision: run.revision, fingerprint: run.blueprint!.fingerprint, instruction: '按当前确认的学习范围重新安排课程。', requestKey: crypto.randomUUID()
        })}>按当前范围重新规划</button>
      </section>}
      {run.status === 'awaiting_blueprint' && run.blueprint && !run.blueprint.needsReplan &&
        <section className="sa-craft-blueprint" aria-label="模型生成的课程蓝图">
          <h3>{run.blueprint.title}</h3><p>{run.blueprint.overview}</p><p>{run.blueprint.scopeNote}</p>
          {!run.blueprint.learnerResults ? <p>{topicRun(run) ? '这份蓝图仅参考你的主题、学习目标和回答，没有使用孩子的测量结果。'
            : studentId && run.modelId !== teachingProject
            ? '当前档案的本学科已学范围内暂无可参考的正式测量。按你的回答和目标规划，未测内容不会算作薄弱。'
            : '这份蓝图只参考你的目标、回答和检索资料，没有使用孩子的测量结果。'}</p>
            : <details className="sa-craft-results">
              <summary>这份蓝图参考了已有的正式测量结果</summary><p>{run.blueprint.learnerResults.notice}</p>
              {([['稳固',run.blueprint.learnerResults.secure],['不稳固',run.blueprint.learnerResults.fragile],['学习中',run.blueprint.learnerResults.learning]] as const)
                .filter(([,names]) => names.length).map(([label,names]) => <p key={label}><b>{label}：</b>{names.join('、')}</p>)}
              <p>本次只在规划蓝图时提供知识点名称与分组。可在下方调整学习目标，不会改动原测量记录。</p>
              <small>纳入的最近一次测量时间为 {new Date(run.blueprint.learnerResults.measuredAt).toLocaleString('zh-CN')}。</small>
              {!!run.blueprint.learnerResults.insufficientCount && <p>还有 {run.blueprint.learnerResults.insufficientCount} 个知识点证据不足，未纳入规划。</p>}
              {!!run.blueprint.learnerResults.omittedCount && <p>为控制蓝图长度，另有 {run.blueprint.learnerResults.omittedCount} 个已测知识点未列出。</p>}
            </details>}
          <BlueprintEditor key={run.id + ':' + run.blueprint.fingerprint}
            plan={run.blueprint} single={run.scale === 'single'} blocked={blocked || projectUncertain} pending={pending}
            submit={(action, body) => void send(craftPath + '/' + run.id + '/' + action, {
              ...body, expectedRevision: run.revision, fingerprint: run.blueprint!.fingerprint, requestKey: crypto.randomUUID()
            })}/>
        </section>}
      {run.status === 'building' && <div className="sa-craft-writing" role="status">
        <strong>{task?.state === 'retry_wait' ? '服务端正在等待重试，无需重复提交' : task?.state === 'queued' ? '生成任务已排队'
          : task?.state === 'cancel_requested' ? '正在停止生成' : !remaining ? '正在读取生成进度'
          : remaining.stage === 'planning' ? '正在规划学习路线' : remaining.stage === 'reviewing' ? '正在复核讲解与练习'
          : remaining.stage === 'integrating' || remaining.stage === 'completed' ? '正在整合课程' : '正在逐课编写'}</strong>
        <p>你可以离开页面，稍后从生成记录接着查看。</p>
      </div>}
      {run.preview && <CraftDelivery run={run} preview={run.preview} blocked={blocked || projectUncertain}
        submit={(action, body) => void send(craftPath + '/' + run.id + '/' + action, {
          ...body, expectedRevision: run.revision, fingerprint: run.preview!.fingerprint, requestKey: crypto.randomUUID()
        })}/>}
      {remaining && run.status !== 'completed' && run.status !== 'awaiting_blueprint' &&
        <LessonProgress progress={remaining} running={run.status === 'building' && task?.state === 'running'}/>}
      {!needsAttention && projectUncertain && <p role="alert">{modelTaskFailure('assistant_portal_uncertain')}</p>}
      {run.modelId === teachingProject && run.status !== 'completed' && !projectUncertain && <p>{pairingNote}</p>}
      {run.status==='completed'&&course&&course.id===run.courseId&&<div className="sa-craft-result"><h3>{course.title}</h3>
        <p>{course.lessonCount} 节课已生成，可以直接审阅后开始学习。</p><ol>{course.lessons.map(lesson=><li key={lesson.id}>{lesson.title}</li>)}</ol>
        <Link className="sa-craft-primary" href={'/studio/source-courses?'+new URLSearchParams({course:course.id,...sourceScope})}>打开课程 →</Link></div>}
      <footer className="sa-craft-controls">
        {[...pendingStates,'awaiting_answers','awaiting_blueprint','lesson_ready'].includes(run.status) &&
          <button disabled={blocked} onClick={()=>control('cancel')}>停止生成</button>}
        <button disabled={blocked} onClick={()=>{route(null);setRun(null);setCourse(null);setAnswers({});}}>另起一个学习主题</button>
      </footer>
    </section>}
    {history.length > 0 && <details className="sa-craft-history">
      <summary>最近30条课程生成记录</summary>
      {history.map(item => <button key={item.id} type="button" disabled={busy} aria-current={run?.id === item.id || undefined}
        data-attention={item.status === 'failed' || item.errorCode === 'assistant_portal_uncertain'} onClick={() => {
        route(item.id); accept({ ...item, blueprint:undefined });
        setAnswers(item.answers ? Object.fromEntries(item.answers.map(a => [a.questionId,a])) : {});
        setScale(item.scale ?? 'standard'); setRefresh(v => v + 1);
      }}><span>{item.title ?? item.prompt}</span><small>{stateLabel(item)}</small></button>)}
    </details>}
  </div>;
}
