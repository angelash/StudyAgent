/* Isolated browser server: deterministic model; loopback fixture clients keep distinct rate-limit buckets. */
require('reflect-metadata');
const path=require('node:path'),{NestFactory}=require('@nestjs/core');
const root=path.resolve(__dirname,'../..'),directory=path.resolve(process.env.STUDY_DATA_DIR??'.');
if(!directory.startsWith(path.join(root,'data','qa')+path.sep)||process.env.STUDY_STORAGE!=='sqlite'||process.env.XIAOJIU_CHAT_ENABLED!=='false')throw new Error('Source course fixture server requires an isolated QA directory, SQLite and disabled live models');
const{sourceCourseLongFixture}=require('./source-course-fixture.cjs');
const averageFixture=require('./course-craft-average-fixture.cjs');
(async()=>{
  process.env.STUDY_ASSET_ROOT=require('./paper-practice-fixture.cjs').preparePaperPracticeAssets(directory,root);
  const{AppModule}=require('../../apps/api/dist/apps/api/src/app.module.js'),{XiaojiuChatService}=require('../../apps/api/dist/apps/api/src/modules/ai/xiaojiu-chat.service.js');
  const app=await NestFactory.create(AppModule,{logger:false});require('../../apps/api/dist/apps/api/src/common/http-body.js').configureJsonBody(app);app.setGlobalPrefix('api');
  app.getHttpAdapter().getInstance().set('trust proxy','loopback');
  const{ProcessingWorkerService}=require('../../apps/api/dist/apps/api/src/modules/processing/processing-worker.service.js'),{InMemoryStoreService}=require('../../apps/api/dist/apps/api/src/infrastructure/in-memory-store.service.js'),pdfWorker=app.get(ProcessingWorkerService),pdfStore=app.get(InMemoryStoreService),originalPdfCheckpoint=pdfWorker.saveStudioPage.bind(pdfWorker),pausedPdf=new Set();
  pdfWorker.saveStudioPage=async(task,data)=>{await originalPdfCheckpoint(task,data);if(data.stage!=='checkpoint'||data.page!==2)return;const material=await pdfStore.requestContext(()=>pdfStore.find('studioSourceMaterials',{id:String(task.payload.materialId)}));if(!material?.filename.includes('[pause-page-once]')||pausedPdf.has(material.id))return;pausedPdf.add(material.id);await new Promise((resolve,reject)=>{const signal=pdfWorker.abort?.signal,abort=()=>{clearTimeout(timer);reject(new Error('Fixture page pause cancelled'));},timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},12000);if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});});};
  const repairWorker=app.get(require('../../apps/api/dist/apps/api/src/modules/learning/studio-original-repair-worker.service.js').StudioOriginalRepairWorkerService),pausedRepairs=new Set();
  repairWorker.afterPhase=async phase=>{if(phase!=='candidate_published')return;const pending=await pdfStore.requestContext(()=>pdfStore.inspect('studioOriginalRepairs').find(row=>row.status==='restoring'&&!pausedRepairs.has(row.materialId)&&pdfStore.find('studioSourceMaterials',{id:row.materialId})?.filename.includes('[pause-repair-once]')));if(pending){pausedRepairs.add(pending.materialId);await new Promise(resolve=>setTimeout(resolve,8000));}};
  const provider=app.get(XiaojiuChatService),original=provider.structured.bind(provider),attempts=new Map();
  // Course crafting needs a connected model and web search. Like the teaching fixture, only the crafting service sees an
  // enabled model, so ordinary assistant paths keep their "model not connected" behaviour.
  const craftProvider=Object.create(provider);Object.defineProperty(craftProvider,'enabled',{configurable:true,get:()=>true});
  app.get(require('../../apps/api/dist/apps/api/src/modules/learning/course-craft.service.js').CourseCraftService).chat=craftProvider;
  app.get(require('../../apps/api/dist/apps/api/src/modules/learning/course-craft-research.service.js').CourseCraftResearchService).search=async prompt=>
    prompt===averageFixture.topic?averageFixture.research():[{title:'合成课堂记录来源',url:'https://example.org/anonymous-learning',kind:'search_excerpt',retrievedAt:new Date().toISOString(),
    content:'匿名阅览室观察：两个周末排队，两个工作日有空位。尚未记录晚间，也不知道当天是否有活动。只记录人数和开放时段，不收集个人姓名。'}];
  const originalReply=provider.reply.bind(provider),turnAttempts=new Map();
  const ordinaryReply=require('./assistant-turn-fixture.cjs').installAssistantTurnFixture(app);
  require('./assistant-practice-fixture.cjs').installAssistantPracticeFixture(app);
  require('./controlled-contrast-fixture.cjs').installControlledContrastFixture(app);
  const generatedTeachingReply=require('./assistant-teaching-fixture.cjs').installAssistantTeachingFixture(app);
  const guidanceReply=require('./guidance-model-fixture.cjs').installGuidanceModelFixture(app);
  const sourceCheckReply=require('./source-check-fixture.cjs').installSourceCheckFixture(app);
  const topicReply=require('./topic-whiteboard-fixture.cjs').installTopicWhiteboardFixture(app);
  const assistantWhiteboardReply=require('./assistant-whiteboard-fixture.cjs').installAssistantWhiteboardFixture(app);
  const whiteboardQuestionReply=require('./whiteboard-question-fixture.cjs').installWhiteboardQuestionFixture();
  const teachingReply=require('./teaching-tool-fixture.cjs').installTeachingToolFixture(app);
  provider.reply=async input=>{
    if(!input.classroomBoard){
      let context;try{context=JSON.parse(input.context);}catch{return originalReply(input);}
      const ordinary=context&&Object.hasOwn(context,'currentQuestion')&&Object.hasOwn(context,'evidenceIds')&&Object.hasOwn(context,'scope');
      return ordinary||input.assistantPractice||context?.priorExplanation?ordinaryReply(input):originalReply(input);
    }
    const count=(turnAttempts.get(input.message)??0)+1;turnAttempts.set(input.message,count);
    if(count===1&&input.message.includes('[fail-turn-once]'))throw new Error('Synthetic turn failure');
    if(count===1&&input.message.includes('[pause-turn-once]'))await new Promise((resolve,reject)=>{
      const timer=setTimeout(resolve,8000);input.signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(new Error('Synthetic turn cancellation'));},{once:true});
    });
    const fixture=require('./classroom-board-fixture.cjs').classroomBoardFixture(input.message);
    if(input.classroomFeedback){
      const quickCheck=require('./classroom-board-fixture.cjs').classroomQuickCheckFixture();
      const {parseClassroomFeedback}=require('../../apps/api/dist/apps/api/src/modules/ai/classroom-feedback.js');
      return {...parseClassroomFeedback({...fixture,quickCheck}),modelId:input.modelId,modelName:'Synthetic classroom fixture'};
    }
    const payload=input.classroomPresentation?require('../../apps/api/dist/apps/api/src/modules/ai/classroom-reply-board.js').parseClassroomReplyBoard(fixture):{...fixture,board:{title:fixture.board.title,points:fixture.board.points,diagram:fixture.board.diagram}};
    return{...payload,modelId:input.modelId,modelName:'Synthetic classroom fixture'};
  };
  provider.structured=async(input,schema,check,custom=true)=>{
    const generatedTeaching=await generatedTeachingReply(input,check);if(generatedTeaching)return generatedTeaching;
    const sourceWhiteboard=await assistantWhiteboardReply(input,check);if(sourceWhiteboard)return sourceWhiteboard;
    const teaching=await teachingReply(input,check);if(teaching)return teaching;
    const question=await whiteboardQuestionReply(input,check);if(question)return question;
    const topic=await topicReply(input,check);if(topic)return topic;
    const sourceCheck=await sourceCheckReply(input,check);if(sourceCheck)return sourceCheck;
    const guidance=await guidanceReply(input,check);if(guidance)return guidance;
    // Course crafting (230): the first stage carries only the topic and search excerpts, no source-course goal.
    const craftContext=(()=>{try{return JSON.parse(input.context);}catch{return null;}})();
    if(custom&&Array.isArray(craftContext?.sources)&&(craftContext.prompt===averageFixture.topic||craftContext.topic===averageFixture.topic))
      return{...check(averageFixture.reply(craftContext,input.message)),modelId:input.modelId,modelName:'平均数课程合成测试'};
    if(custom&&craftContext&&typeof craftContext.prompt==='string'&&Array.isArray(craftContext.sources)&&!craftContext.goal)return{...check({title:'从观察到解释',overview:'比较匿名观察中的条件、事实与解释，设计后续验证。',
      questions:[{id:'background',title:'你已学过哪些方法？',kind:'multiple',options:[{id:'record',label:'记录事实'},{id:'compare',label:'比较条件'}]},{id:'goal',title:'希望怎样学习？',kind:'single',options:[{id:'example',label:'从例子开始'},{id:'concept',label:'先理解概念'}]}]}),
      modelId:input.modelId,modelName:'Browser fixture · not a real model'};
    if(!custom)return original(input,schema,check,custom);
    const context=JSON.parse(input.context),stage=JSON.parse(input.message),count=(attempts.get(context.goal)??0)+1;attempts.set(context.goal,count);
    const key=context.goal+'|'+stage.stage+'|'+stage.lessonIndex,stageCount=(attempts.get(key)??0)+1;attempts.set(key,stageCount);
    if(count===1&&context.goal.includes('[fail-once]'))throw new Error('fixture generation failure');
    if(stageCount===1&&stage.stage==='lesson'&&stage.lessonIndex===1&&context.goal.includes('[fail-later-once]'))throw new Error('fixture later lesson failure');
    const reviewPause=stageCount===1&&stage.stage==='review'&&stage.lessonIndex===0&&context.goal.includes('[pause-review-once]');
    if(count===1&&context.goal.includes('[pause-once]')||reviewPause)await new Promise((resolve,reject)=>{
      const abort=()=>{clearTimeout(timer);reject(new Error('fixture cancelled'));},timer=setTimeout(()=>{input.signal?.removeEventListener('abort',abort);resolve();},reviewPause?12000:20000);
      if(input.signal?.aborted)abort();else input.signal?.addEventListener('abort',abort,{once:true});
    });
    const crafted=sourceCourseLongFixture(context,input.message);
    if(stage.stage==='outline'&&!stage.node&&context.topic&&Array.isArray(crafted.lessons))crafted.units=[{title:'观察与比较',objective:'区分事实与解释',lessonIndices:crafted.lessons.map((_,index)=>index)}];
    return{...check(crafted),modelId:input.modelId,modelName:'Browser fixture · not a real model'};
  };
  const {ClassroomImageService}=require('../../apps/api/dist/apps/api/src/modules/ai/classroom-image.service.js'),sharp=require('sharp'),fs=require('node:fs'),imageService=app.get(ClassroomImageService),imageAttempts=new Map();
  imageService.capabilities=async()=>({available:true,modelId:'gpt-image-2',reason:'ready',message:'Browser image fixture, not a real provider'});
  imageService.figureCapabilities=async()=>({...await imageService.capabilities(),editAvailable:true});
  imageService.generate=async(prompt,directory,signal,options)=>{const count=(imageAttempts.get(prompt)??0)+1;imageAttempts.set(prompt,count);
    if(count===1&&prompt.includes('[image-fail-once]'))throw new Error('fixture image failure');
    if(count===1&&prompt.includes('[image-pause-once]'))await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,12000);signal.addEventListener('abort',()=>{clearTimeout(timer);reject(new Error('fixture image cancelled'));},{once:true});});
    const output=path.join(directory,'browser-fixture.png');if(options?.size==='1536x1024')fs.copyFileSync(path.join(root,'resources/teaching-visuals/topic-whiteboard/sociology-intersection-no-heading-3f4d62a9.png'),output);
    else await sharp({create:{width:1024,height:1024,channels:3,background:{r:223,g:234,b:248}}}).png().toFile(output);const promptPath=path.join(directory,'browser-prompt.txt');fs.writeFileSync(promptPath,prompt);return{output,promptPath};};
  imageService.edit=async(prompt,directory,source,signal,options)=>{if(!fs.readFileSync(source).subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('Expected actual fixture PNG original');return imageService.generate(prompt,directory,signal,options);};
  require('./classroom-caption-fixture.cjs').installCaptionFixture(app);
  require('./answer-journey-fixture.cjs').installAnswerJourneyFixture(app);
  require('./whiteboard-media-fixture.cjs').installWhiteboardMediaFixture(app);
  app.enableCors({origin:(process.env.CORS_ORIGINS??'').split(',').filter(Boolean),credentials:true});await app.init();await app.listen(Number(process.env.API_PORT??4107),'127.0.0.1');require('../../apps/api/dist/apps/api/src/infrastructure/http-keep-alive.js').configureProxyKeepAlive(app.getHttpServer());
  for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>void app.close().then(()=>process.exit(0)));
})().catch(error=>{console.error(error.message);process.exitCode=1;});
