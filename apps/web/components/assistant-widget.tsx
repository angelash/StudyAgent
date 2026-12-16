'use client';
import * as React from 'react';
import { AssistantDock } from '@study-agent/ui';
import { ReplyText } from './reply-text';
import type { AssistantFeedback, AssistantHistoryMessage, AssistantHistorySearch, AssistantTurnView, AssistantTeachingSelection } from '@study-agent/contracts';
import { taskErrorText, taskRequest } from '../lib/model-task-feedback';
import { useSessionUser } from '../lib/session-user';
import { useAssistantConversation } from '../lib/assistant-conversation';
import { XiaojiuModelPicker, useXiaojiuModels, verifyPlatformModel } from './xiaojiu-model-picker';
import { ProjectReceipt } from './project-receipt';
import { internalAssistantHref } from '../lib/assistant-course-navigation';
import { AssistantReplyFeedback, reusableReply } from './assistant-reply-feedback';
import { AssistantNotesPanel } from './assistant-notes';
import { AssistantWhiteboardsPanel } from './assistant-whiteboards';
import { AssistantGuidancePanel } from './assistant-guidance';
import { AssistantPracticesPanel } from './assistant-practices';
import { AssistantCardsPanel } from './assistant-cards';
import { AssistantQuickQuestions } from './assistant-quick-questions';
import './assistant-actions.css';
import { AssistantConnections, allowPortalRequest, assistantConnectionNotice, assistantReplyLabel, portalModel, useAssistantConnections } from './assistant-connections';
import './assistant-widget.css';

export type AssistantComposerContext = {
  conversation: Omit<ReturnType<typeof useAssistantConversation>, 'submit'> & {
    submit(modelId: string, recover?: boolean): Promise<void>;
  };
  models: ReturnType<typeof useXiaojiuModels>;
  blocked: boolean;
};
type AssistantWidgetProps={userRole:'student'|'parent';studentId:string|null;subject?:'math'|'chinese'|'english'|'chemistry'|null;
  pageContext:'student_home'|'assessment'|'mission'|'review'|'weekly_report'|'classroom'|'studio'|'course';contextRefType?:'practice'|'diagnostic'|'plan'|'classroom_lecture'|'primary_unit'|'material_lesson'|null;
  contextRefId?:string|null;contextItemId?:string|null;title:string;subtitle:string;inline?:boolean;readOnly?:boolean;frozenLectureSessionId?:string;
  contextSelection?:AssistantTeachingSelection;deferSession?:boolean;readOnlyMessage?:string;renderComposer?:(context:AssistantComposerContext)=>React.ReactNode};
const labels={queued:'已排队',running:'正在生成',validating:'正在检查回答',completed:'回答已保存',failed:'本次未完成',cancelled:'已取消',cancelling:'正在取消'};
const portalTurn=(turn:AssistantTurnView)=>portalModel(turn.modelId)||portalModel(turn.requestedModelId);
function status(turn:AssistantTurnView) {
  if(turn.task?.errorCode==='assistant_portal_uncertain')return '工作台结果待核对';
  if(portalTurn(turn)&&turn.status==='cancelled')return '已停止等待';
  return turn.task?.state==='retry_wait'?'等待恢复':labels[turn.status];
}
function InlineAssistantFrame(props:React.ComponentProps<typeof AssistantDock>){return <section className="sa-inline-assistant" aria-label={props.title}>{props.children}</section>;}

export function AssistantWidget(props:AssistantWidgetProps){
  const identity=useSessionUser(),[open,setOpen]=React.useState(Boolean(props.inline)),[historyOpen,setHistoryOpen]=React.useState(false);
  const [notes,setNotes]=React.useState<{boundary:string;ids:string[]}|null>(null);
  const [cards, setCards] = React.useState<{boundary:string;ids:string[]}|null>(null);
  const [whiteboards,setWhiteboards]=React.useState<{boundary:string;ids:string[]}|null>(null);
  const [guidance,setGuidance]=React.useState<{boundary:string;ids:string[]}|null>(null);
  const [practices,setPractices]=React.useState<{boundary:string;ids:string[]}|null>(null);
  const [history,setHistory]=React.useState<AssistantHistorySearch|null>(null),[historyQuery,setHistoryQuery]=React.useState(''),[historyBusy,setHistoryBusy]=React.useState(false),[historyError,setHistoryError]=React.useState('');
  const [messageQuery,setMessageQuery]=React.useState('');
  const historyEpoch=React.useRef(0),historyAbort=React.useRef<AbortController|null>(null),log=React.useRef<HTMLDivElement>(null),follow=React.useRef(true);
  const currentIdentity=React.useRef(identity?.id);currentIdentity.current=identity?.id;
  const locateEpoch=React.useRef(0);
  const context=JSON.stringify({userRole:props.userRole,studentId:props.studentId,subject:props.subject??null,pageContext:props.pageContext,
    contextRefType:props.contextRefType??null,contextRefId:props.contextRefId??null,contextItemId:props.contextItemId??null,...(props.contextSelection?{contextSelection:props.contextSelection}:{})});
  const current=useAssistantConversation({open,ownerId:identity?.id??null,scope:context,context,readOnly:props.readOnly,frozenLectureSessionId:props.frozenLectureSessionId,deferSession:props.deferSession});
  const platform=useXiaojiuModels(open&&!!identity);
  const connectionOwner=open&&identity&&!identity.studentId&&['admin','parent'].includes(identity.role)&&props.userRole==='parent'&&props.pageContext==='studio'&&
    !props.studentId&&!props.subject&&!props.contextRefType&&!props.contextRefId&&!props.contextItemId&&!props.readOnly ? identity.id : null;
  const connections=useAssistantConnections(connectionOwner,platform);
  const models=connections.models,{catalog,modelId,setModelId,error:modelError,reload:reloadModels}=models;
  const destination = React.useRef({ modelId, desktop: connections.projectModel.desktopModelId });
  destination.current = { modelId, desktop: connections.projectModel.desktopModelId };
  async function verifyDestination(target: string, desktop?: string) {
    if (target.startsWith('personal-')) return connections.verify(target, desktop);
    if (connectionOwner) {
      try { await verifyPlatformModel(connectionOwner, target); }
      catch (error) { void reloadModels(); throw error; }
    }
  }
  // The inline studio composer and the standard dock share this last check, including same-key recovery.
  const conversation = { ...current,
    async submit(id:string, recover=false, feedback?: AssistantFeedback) {
      const pending = recover ? current.pending : null;
      if (recover && !pending) return;
      if (!pending && (!models.available || id !== modelId)) return;
      const target = pending?.modelId ?? id;
      const desktopModelId = pending ? pending.desktopModelId : connections.projectModel.desktopModelId;
      if (target.startsWith('personal-') && (!connectionOwner || !pending && connections.selected?.id !== target)) return;
      await current.submit(target, recover, desktopModelId, async (command, signal) => {
        if (command.modelId !== target || command.desktopModelId !== desktopModelId) return false;
        await verifyDestination(target, desktopModelId);
        if (signal.aborted || currentIdentity.current !== identity?.id) return false;
        if (!recover && (destination.current.modelId !== target || destination.current.desktop !== desktopModelId))
          throw Error('服务或型号已切换，原问题没有发送。请核对后再发送。');
        return allowPortalRequest(target, command.message, desktopModelId);
      }, feedback);
    },
    editOriginal() {
      if (connectionOwner && current.turn) connections.restore(current.turn);
      current.editOriginal();
    },
  };
  const locationSessionId=conversation.historical??conversation.viewSessionId;
  const reusable = React.useMemo(() => conversation.messages.filter(reusableReply), [conversation.messages]);
  const locationKey=JSON.stringify([identity?.id,context,conversation.historical,locationSessionId,open]);
  const locationBoundary=React.useRef({key:locationKey,version:0});
  if(locationBoundary.current.key!==locationKey)locationBoundary.current={key:locationKey,version:locationBoundary.current.version+1};
  React.useEffect(()=>()=>{locateEpoch.current++;},[]);
  React.useEffect(()=>{historyEpoch.current++;historyAbort.current?.abort();setHistoryOpen(false);setHistory(null);setHistoryError('');setHistoryQuery('');setMessageQuery('');},[identity?.id,context]);
  React.useEffect(()=>()=>historyAbort.current?.abort(),[]);
  React.useEffect(()=>{if(follow.current)log.current?.scrollTo({top:log.current.scrollHeight,behavior:'instant'});},[conversation.messages.length,conversation.viewSessionId]);
  React.useEffect(()=>{if(conversation.messageAnchor){const target=log.current?.querySelector<HTMLElement>('[data-message-id="'+CSS.escape(conversation.messageAnchor)+'"]');target?.focus({preventScroll:true});target?.scrollIntoView({block:'center',behavior:'instant'});}},[conversation.messages.length,conversation.messageAnchor]);
  async function searchHistory(page=1){
    const revision=++historyEpoch.current;historyAbort.current?.abort();const c=new AbortController();historyAbort.current=c;setHistoryBusy(true);setHistoryError('');
    try{const result=await taskRequest<AssistantHistorySearch>('/ai/assistant/history?query='+encodeURIComponent(historyQuery)+'&page='+page,{signal:c.signal});if(revision===historyEpoch.current)setHistory(result);}
    catch(e){if(revision===historyEpoch.current&&!c.signal.aborted)setHistoryError(taskErrorText(e));}
    finally{if(revision===historyEpoch.current)setHistoryBusy(false);}
  }
  function toggleHistory(){setHistoryOpen(v=>!v);if(!historyOpen)void searchHistory();}
  async function locate(){
    if(!locationSessionId)return;setHistoryError('');const owner=identity?.id,revision=++locateEpoch.current,boundary=locationBoundary.current.version;
    try{const page=await taskRequest<{location:{href:string|null}}>('/ai/assistant/sessions/'+locationSessionId+'/messages/page?pageSize=1');
      const href=internalAssistantHref(page.location.href);if(owner!==currentIdentity.current||revision!==locateEpoch.current||boundary!==locationBoundary.current.version)return;if(href)window.location.assign(href);else setHistoryError('这段对话没有可直接打开的学习活动。');
    }catch(e){if(owner===currentIdentity.current&&revision===locateEpoch.current&&boundary===locationBoundary.current.version)setHistoryError(taskErrorText(e));}
  }
  const t=conversation.turn,canCancel=!!t&&['queued','running','validating'].includes(t.status);
  const inPortal=!!t&&portalTurn(t);
  const canRetry=!inPortal&&!props.readOnly&&conversation.currentCourse?.canSend!==false&&!!t&&['failed','cancelled'].includes(t.status)
    &&t.task?.errorCode!=='assistant_context_changed'&&t.task?.errorCode!=='assistant_portal_uncertain';
  const connectionNotice=t&&assistantConnectionNotice(t);
  const blocked=conversation.loading||conversation.busy||conversation.waiting||!!conversation.pending||!!conversation.historical||conversation.mismatch||
    !conversation.sessionId||Boolean(props.readOnly)||conversation.currentCourse?.canSend===false;
  const teaching = ['studio', 'classroom', 'student_home', 'course'].includes(props.pageContext) &&
    props.contextRefType !== 'practice' && props.contextRefType !== 'diagnostic';
  const readOnly = Boolean(props.readOnly || conversation.historical || conversation.currentCourse?.canSend === false);
  function openCards(ids: string[]) {
    follow.current = false;
    setNotes(null); setWhiteboards(null); setGuidance(null); setPractices(null);
    setCards({ boundary: locationKey, ids });
  }
  function followup(messageId: string, action: AssistantFeedback['action']) {
    if (blocked || !models.available) return;
    follow.current = true;
    void conversation.submit(modelId, false, { messageId, action });
  }
  function replyActions(message: AssistantHistoryMessage) {
    const personal = modelId.startsWith('personal-') || message.modelId?.startsWith('personal-');
    const differentApi = (modelId.startsWith('api-') || message.modelId?.startsWith('api-')) && message.modelId !== modelId;
    const canAsk = !readOnly && teaching && message.sessionId === conversation.sessionId &&
      Boolean(message.modelId && message.source && message.source !== 'rules');
    const manual = '请再举一个不同的例子，并说明条件和结论。';
    return <>
      {message.feedback && <button type="button" className="assistant-original" onClick={() => {
        follow.current = false; void conversation.locateMessage(message.feedback!.messageId);
      }}>回看原解释 ↗</button>}
      {!!message.quickQuestions?.length && identity && <AssistantQuickQuestions
        key={locationKey + ':' + message.id} ownerId={identity.id} message={message}
        readOnly={readOnly || !teaching} disabled={blocked} onUpdate={conversation.updateQuickQuestions}/>}
      <div className="assistant-answer-actions">
        {canAsk && !personal && !differentApi && <>
          <button type="button" disabled={blocked || !models.available} onClick={() => followup(message.id, 'example')}>再举一个例子</button>
          <button type="button" disabled={blocked || !models.available} onClick={() => followup(message.id, 'practice')}>练两题</button>
        </>}
        {canAsk && personal && <button type="button" disabled={blocked || conversation.input.length + manual.length >= 3000}
          onClick={() => {
            conversation.change([conversation.input, manual].filter(Boolean).join('\n'));
            log.current?.closest('.learning-assistant')?.querySelector('textarea')?.focus();
          }}>写入举例请求</button>}
        <button type="button" disabled={Boolean(conversation.currentCourse?.blocked)} onClick={() => openCards([message.id])}>做复习卡</button>
      </div>
      {canAsk && differentApi && !personal && <small>选回原回答的模型，即可继续举例或练习。</small>}
    </>;
  }
  const Frame=props.inline?InlineAssistantFrame:AssistantDock;
  return <Frame title={props.title} subtitle={props.subtitle} open={open} compact onToggle={()=>setOpen(v=>!v)}>
    {!identity?<p role="status">{identity===undefined?'正在确认学习身份…':'请先进入学习或登录家长账号，再使用助教。'}</p>:!conversation.matches?<p role="status">正在切换到当前学习对话…</p>:
    <div className="learning-assistant" data-history={!!conversation.historical} data-empty={!conversation.messages.length&&!t&&!conversation.pending}>
      <div className="assistant-toolbar"><span>{conversation.historical?'历史对话':'当前学习对话'}</span><button type="button" aria-expanded={historyOpen} onClick={toggleHistory}>查找历史</button>{locationSessionId&&<><button type="button" onClick={()=>{setGuidance(null);setPractices(null);setWhiteboards(null);setNotes({boundary:locationKey,ids:[]});}}>我的笔记</button><button type="button" onClick={()=>{setGuidance(null);setPractices(null);setNotes(null);setWhiteboards({boundary:locationKey,ids:[]});}}>对话白板</button><button type="button" onClick={()=>{setGuidance(null);setNotes(null);setWhiteboards(null);setPractices({boundary:locationKey,ids:[]});}}>对话练习</button><button type="button" onClick={()=>{setGuidance(null);setPractices(null);setNotes(null);setWhiteboards(null);setGuidance({boundary:locationKey,ids:[]});}}>困难与指导</button>
        <button type="button" onClick={() => openCards([])}>我的复习卡</button>
      </>}</div>
      {historyOpen&&<section className="assistant-search" aria-label="助教历史检索"><form onSubmit={e=>{e.preventDefault();void searchHistory();}}>
        <label>检索我的学习对话<input aria-label="检索历史关键词" value={historyQuery} maxLength={120} onChange={e=>setHistoryQuery(e.target.value)} placeholder="问题、解释或关键词"/></label>
        <button disabled={historyBusy}>{historyBusy?'正在检索…':'搜索历史'}</button></form>
        {historyError&&<p role="alert" className="assistant-error">{historyError}</p>}
        {history&&!historyBusy&&<><p className="assistant-search-count">找到 {history.total} 段对话</p><ol>{history.sessions.map(row=><li key={row.sessionId}>
          <button type="button" onClick={()=>{follow.current=!row.matchId;conversation.browse(row.sessionId,row.lastTurnId,row.matchId);setHistoryOpen(false);setMessageQuery('');}}><span>{row.preview}</span>
            <small>{row.lastTurn?status(row.lastTurn)+' · ':''}{row.messageCount} 条已保存消息</small></button></li>)}</ol>
          <div className="assistant-history-pages"><button disabled={history.page===1||historyBusy} onClick={()=>void searchHistory(history.page-1)}>上一页会话</button><span>第 {history.page} 页</span><button disabled={history.page*history.pageSize>=history.total||historyBusy} onClick={()=>void searchHistory(history.page+1)}>下一页会话</button></div></>}
      </section>}
      {conversation.historical?<aside className="assistant-history-banner"><p>正在回看已保存的提问和回答。</p><div><button onClick={()=>{follow.current=true;conversation.browse(null);setMessageQuery('');}}>返回当前学习对话</button><button onClick={()=>void locate()}>回到相关学习位置</button></div></aside>:
        <p className="assistant-intro">{props.pageContext==='classroom'||props.pageContext==='studio'?'围绕具体问题讲解，用例子、反例和新情境核对理解。':props.contextItemId?'围绕当前题目理清下一步；得到帮助后的表现会单独记录。':props.userRole==='student'?'告诉我卡住的一步，我们一起理清思路。':'根据已有学习证据，一起商量怎样陪伴。'}</p>}
      {props.readOnly&&!conversation.historical&&<p className="assistant-notice" role="status">{props.readOnlyMessage??<>正在只读原{props.pageContext==='course'?'课程':'讲座'}版本。原问题与草稿保留，请打开当前版本后再提问。</>}</p>}
      {historyError&&!historyOpen&&<p role="alert" className="assistant-error">{historyError}</p>}
      {conversation.loading&&<p role="status">正在取回对话与提问状态…</p>}
      {(conversation.messages.length>0||messageQuery||conversation.messageAnchor)&&<form className="assistant-message-search" onSubmit={e=>{e.preventDefault();follow.current=false;void conversation.searchMessages(messageQuery);}}>
        <label>当前会话关键词<input aria-label="检索当前对话" value={messageQuery} onChange={e=>setMessageQuery(e.target.value)} maxLength={120}/></label>
        <button disabled={conversation.busy||!messageQuery.trim()}>查找这段对话</button>{(messageQuery||conversation.messageAnchor)&&<button type="button" onClick={()=>{setMessageQuery('');follow.current=true;void conversation.resetMessages();}}>恢复最近消息</button>}
      </form>}
      <div ref={log} className="assistant-history" role="log" aria-live="polite" aria-label="当前学习对话" onScroll={e=>{const el=e.currentTarget;follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<40;}}>
        {conversation.cursor&&<button className="assistant-load-older" disabled={conversation.busy} onClick={()=>{follow.current=false;void conversation.older();}}>更早的消息</button>}
        {conversation.messages.map(m=><article className={'assistant-message from-'+m.sender}
          key={m.id} data-message-id={m.id} id={'assistant-message-'+m.id} tabIndex={-1}>
          <strong>{m.sender==='assistant'?'学习助教':'我'}</strong>
          {!reusableReply(m) ? <p className="assistant-withheld" role="status">
            {m.reviewStatus === 'withdrawn' ? '管理员已撤回这条回答。' : '这条回答已隐藏，等待审核。'}
          </p> : <>
          <p>{m.sender === 'assistant' ? <ReplyText text={m.content}/> : m.content}</p>
          {m.reviewStatus === 'restored' && <small>管理员已审核并恢复这条回答。</small>}
          {m.sender==='assistant'&&!!m.sourceReferences?.length&&<nav className="assistant-source-references" aria-label="本次回答的教学出处">{m.sourceReferences.map(ref=>{
            const href=internalAssistantHref(ref.href);if(!href)return null;const url=new URL(href,'https://study.invalid');
            if(url.pathname!=='/studio'||url.searchParams.get('assistantSourceSession')!==m.sessionId||url.searchParams.get('assistantSourceKey')!==ref.key)return null;
            url.searchParams.set('assistantSourceMessage',m.id);
            return <a key={ref.key} href={url.pathname+url.search}><span aria-hidden="true">↗</span> {ref.title}{ref.page?' · 第'+ref.page+'页':''}</a>;
          })}</nav>}
          {m.sender==='assistant'&&<small>{assistantReplyLabel(m)}
            {m.evidenceIds?.length?' · 引用 '+m.evidenceIds.length+' 条学习证据':''}
            {m.assistanceRecorded&&<span>本题已记录使用助教提示。</span>}
          </small>}
          {m.sender === 'assistant' && replyActions(m)}
          <button type="button" className="assistant-note-entry" onClick={()=>{
            follow.current=false;setGuidance(null);setPractices(null);setWhiteboards(null);setNotes({boundary:locationKey,ids:[m.id]});
          }}>整理为笔记</button>
          <button type="button" className="assistant-note-entry" onClick={()=>{
            follow.current=false;setGuidance(null);setPractices(null);setNotes(null);setWhiteboards({boundary:locationKey,ids:[m.id]});
          }}>整理为白板</button>
          <button type="button" className="assistant-note-entry" onClick={()=>{
            follow.current=false;setGuidance(null);setNotes(null);setWhiteboards(null);setPractices({boundary:locationKey,ids:[m.id]});
          }}>安排练习</button>
          <button type="button" className="assistant-note-entry" onClick={()=>{
            follow.current=false;setPractices(null);setNotes(null);setWhiteboards(null);setGuidance({boundary:locationKey,ids:[m.id]});
          }}>核对困难与指导</button>
          {m.sender === 'assistant' && !m.reviewStatus && <AssistantReplyFeedback disabled={conversation.busy || conversation.waiting || conversation.loading}
            onSubmit={category => {
              follow.current = false; historyEpoch.current++; historyAbort.current?.abort();
              setHistoryOpen(false); setHistory(null); setMessageQuery('');
              void conversation.reviewReply(m, category);
            }} />}
          </>}
        </article>)}
        {!conversation.loading&&!conversation.messages.length&&<p className="assistant-empty">{conversation.pending?'原提问已在本机保留，发送结果仍需核对。':conversation.historical?'这段会话暂无已保存回答，可以查看下方提问记录。':'可以先写下卡住的一步，再一起核对已有证据。'}</p>}
      </div>
      {conversation.pending&&!conversation.historical&&<aside className="assistant-turn" aria-label="待确认提问"><strong>发送结果尚未确认</strong><p>{conversation.pending.message}</p>
        <small>原请求已保留 · {conversation.pending.modelId}{conversation.pending.desktopModelId && ' · ' + conversation.pending.desktopModelId}</small>
        <button disabled={conversation.busy||conversation.mismatch||props.readOnly} onClick={()=>void conversation.submit(modelId,true)}>核对原请求</button></aside>}
      {t&&<section className="assistant-turn" aria-label="提问任务" data-status={t.status}><div className="assistant-turn-heading"><strong role="status">{status(t)}</strong><small>{t.modelName}</small></div>
        {t.status === 'completed' && <ProjectReceipt receipt={t.projectReceipt}/>}
        <details open={['queued','running','validating','cancelling','failed','cancelled'].includes(t.status)}><summary>原问题与记录</summary><p>{t.message}</p><small>第 {t.task?.generation??1} 次处理 · {new Date(t.createdAt).toLocaleString('zh-CN')}</small></details>
        {t.task?.errorCode==='assistant_context_changed'&&<p>学习位置、作答或授权已变化。请回到当前上下文重新提问。</p>}
        {connectionNotice&&<p role="status">{connectionNotice}</p>}
        <div className="assistant-task-controls">{canCancel&&<button disabled={conversation.busy} onClick={()=>void conversation.control('cancel')}>{inPortal?'停止等待':'取消生成'}</button>}
          {canRetry&&<button disabled={conversation.busy||conversation.waiting||connections.busy}
            onClick={()=>void conversation.control('retry', connectionOwner ? verifyDestination : undefined)}>重试原任务</button>}
          {!props.readOnly&&!conversation.historical&&!conversation.waiting&&!conversation.pending&&['failed','cancelled'].includes(t.status)&&<button onClick={conversation.editOriginal}>{conversation.input&&conversation.input.trim()!==t.message?'保留草稿并编辑原问题':'作为新问题编辑'}</button>}</div>
      </section>}
      {!!conversation.turns?.turns.length&&<details className="assistant-task-history"><summary>提问记录（已读取 {conversation.turns.turns.length} 条）</summary><ol>{conversation.turns.turns.map(row=><li key={row.id}><button onClick={()=>conversation.selectTurn(row)} aria-current={t?.id===row.id?'true':undefined}><span>{row.message}</span><small>{status(row)} · {row.modelName}</small></button></li>)}</ol>
        {conversation.turns.hasMore&&<button disabled={conversation.busy} onClick={()=>void conversation.moreTurns()}>更早的提问记录</button>}</details>}
      {conversation.storageNotice&&<p className="assistant-storage-notice" role="status">{conversation.storageNotice}</p>}
      {conversation.notice&&<p className="assistant-notice" role="status">{conversation.notice}</p>}{conversation.error&&<p className="assistant-error" role="alert">{conversation.error}</p>}
      {(conversation.busy||conversation.waiting)&&!conversation.suspended&&<button className="assistant-stop-waiting" onClick={conversation.stopWaiting}>{inPortal?'暂停刷新状态':'停止等待'}</button>}
      {(conversation.suspended||conversation.error)&&<button className="assistant-stop-waiting" disabled={conversation.busy||conversation.loading} onClick={()=>void conversation.resume()}>读取最新状态</button>}
      {connectionOwner&&!conversation.historical&&<AssistantConnections key={connectionOwner} state={connections} question={conversation.input}/>}
      {!conversation.historical&&(props.renderComposer?props.renderComposer({conversation,models,blocked}):<form onSubmit={e=>{e.preventDefault();if(!blocked)void conversation.submit(modelId);}}>
        <label>想一起看看什么<textarea aria-label="想一起看看什么" value={conversation.input} onChange={e=>conversation.change(e.target.value)} rows={3}
        placeholder="写下卡住的一步，或想核对的学习表现" maxLength={3000} disabled={blocked}/></label>
        <XiaojiuModelPicker error={modelError} onRetry={reloadModels} catalog={catalog} value={modelId} onChange={setModelId} compact disabled={blocked}/>
        <div className="assistant-controls"><small>收起后任务仍会保留，重新打开可恢复。</small><button disabled={blocked||!models.available||!conversation.input.trim()}>{conversation.busy?'正在确认…':'一起想一想 →'}</button></div>
      </form>)}
      {conversation.mismatch&&!props.readOnly&&<button className="assistant-stop-waiting" onClick={conversation.newScope}>下载原稿并转为新提问</button>}
      {(!props.inline||conversation.input||conversation.messages.length||conversation.pending||t)&&<button className="assistant-export" onClick={conversation.download}>下载提问副本</button>}
    </div>}
    {cards?.boundary === locationKey && identity && locationSessionId && <AssistantCardsPanel
      key={locationKey} ownerId={identity.id} sessionId={locationSessionId} initialIds={cards.ids}
      messages={reusable.filter(message => message.sender === 'assistant')} assessmentBlock={conversation.currentCourse?.blocked}
      onClose={() => setCards(null)} onLocate={id => {
        setCards(null); follow.current = false;
        window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + '#assistant-message-' + encodeURIComponent(id));
        void conversation.locateMessage(id);
      }}/>}
    {notes?.boundary===locationKey&&identity&&locationSessionId&&<AssistantNotesPanel key={locationKey} ownerId={identity.id} sessionId={locationSessionId} initialIds={notes.ids} messages={reusable} assessmentBlock={conversation.currentCourse?.blocked} hasOlder={!!conversation.cursor} loadOlder={conversation.older} searchMessages={conversation.searchMessages} resetMessages={conversation.resetMessages} onClose={()=>setNotes(null)} onLocate={id=>{setNotes(null);follow.current=false;window.history.replaceState(window.history.state,'',window.location.pathname+window.location.search+'#assistant-message-'+encodeURIComponent(id));void conversation.locateMessage(id);}}/>}
    {whiteboards?.boundary===locationKey&&identity&&locationSessionId&&<AssistantWhiteboardsPanel key={locationKey} ownerId={identity.id} sessionId={locationSessionId} initialIds={whiteboards.ids} messages={reusable} assessmentBlock={conversation.currentCourse?.blocked} hasOlder={!!conversation.cursor} loadOlder={conversation.older} searchMessages={conversation.searchMessages} resetMessages={conversation.resetMessages} onClose={()=>setWhiteboards(null)} onLocate={id=>{setWhiteboards(null);follow.current=false;window.history.replaceState(window.history.state,'',window.location.pathname+window.location.search+'#assistant-message-'+encodeURIComponent(id));void conversation.locateMessage(id);}}/>}
    {guidance?.boundary===locationKey&&identity&&locationSessionId&&<AssistantGuidancePanel key={locationKey} ownerId={identity.id} sessionId={locationSessionId} studentId={props.studentId} subject={props.subject??null} initialIds={guidance.ids} messages={reusable} hasOlder={!!conversation.cursor} loadOlder={conversation.older} searchMessages={conversation.searchMessages} resetMessages={conversation.resetMessages} onClose={()=>setGuidance(null)} onLocate={id=>{setGuidance(null);follow.current=false;window.history.replaceState(window.history.state,'',window.location.pathname+window.location.search+'#assistant-message-'+encodeURIComponent(id));void conversation.locateMessage(id);}}/>}
    {practices?.boundary===locationKey&&identity&&locationSessionId&&<AssistantPracticesPanel key={locationKey} ownerId={identity.id} sessionId={locationSessionId} studentId={props.studentId} subject={props.subject??null} initialIds={practices.ids} messages={reusable} hasOlder={!!conversation.cursor} loadOlder={conversation.older} searchMessages={conversation.searchMessages} resetMessages={conversation.resetMessages} onClose={()=>setPractices(null)} onLocate={id=>{setPractices(null);follow.current=false;window.history.replaceState(window.history.state,'',window.location.pathname+window.location.search+'#assistant-message-'+encodeURIComponent(id));void conversation.locateMessage(id);}}/>}
  </Frame>;
}
