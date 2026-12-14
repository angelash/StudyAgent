# StudyAgent

从[当前使用与恢复手册](doc/product/237-learning-delivery-and-recovery.md)进入第一课、回看核查或排查服务。2026-12-15 起按该清单补验 232 的 11 个分块。文末历史数量和上线记录只代表所列日期的范围。

在首页选择「我自己 · 独立学习」和「Instant Assistance」，打开「模型连接」。[小九工作台 HTTP、桌面插件、Codex 网页授权和 DeepSeek API 接入说明](doc/product/236-personal-model-connections.md)包含本机配对、独立自检和平台配置步骤。

当前唯一的产品与实施基线是[HyperKnow 外壳与教学闭环整体重设计](doc/product/232-hyperknow-shell-and-teaching-loop-redesign.md)（2026-11-24），以下各段保留为历史。此前开发按[工作台整合与剩余全部开发计划](doc/product/150-integrated-delivery-plan-and-work-ledger.md)推进：[工作台交互整改](doc/product/149-workspace-centered-interaction-restructuring-proposal.md)已纳入计划，先本地提交计划，再统一工作台、接练习/原因指导/日历复测及其余完整范围。原72项与新增12项分开验收；下方日期交付与旧版本说明保留历史。

新增[广州人教版九上化学教学验证链](doc/product/142-guangzhou-chemistry-teaching-validation.md)，在“我的课程”选择化学即可看到课程卡片（`/studio?view=courses&subject=chemistry`）：七个单元、28个原创教学目标、2016道规则题，配套课前诊断、单元与学期考核，复用课堂、报告、指导、补练与1/3/7/14日复测。家长在课程内为九年级档案添加课程；旧 `/chemistry` 链接转入现有课程页面。实际交付与使用边界见该文档。

[化学图文教程第二版](doc/product/145-chemistry-tutorial-with-figures-and-models.md)补充参考本课题对照、28张原创科学图示、10类可操作模型及28道随堂题。教材参考本与学校现用版次分开说明，历史课堂可保留并主动打开新版。

围绕原子知识点建立的小学语文、数学、英语学习诊断与指导系统。学生按年级、学期、教材和已学范围完成评测；报告保留作答证据、掌握估计与不确定性，针对原因假设安排验证、指导、训练、间隔复测和家长复盘。

当前整体设计见 [功能与设计总册](doc/design/README.md)：概要、核心详细设计、数据状态、部署依赖，以及14个领域114项功能的逐项实现与源码索引。可直接打开 [离线功能浏览器](doc/design/index.html) 检索接口、处理逻辑和能力边界。

当前实现及证据见 [产品建设档案](doc/product/README.md) 和 [实施记录](doc/product/04-delivery-log.md)。本轮完整目标见[体验与内容总计划](doc/product/92-experience-and-content-master-plan.md)，当前72项状态见[逐项需求账本](doc/product/experience/requirements.md)；原验收基线保留在[先前审计](doc/product/68-final-product-acceptance-audit.md)。最近已交付的[112可恢复作答](doc/product/112-recoverable-answer-drafts-and-complete-input-journeys.md)业务为0683a85，精确CI b30f857三组通过，本地与远端均127项浏览器通过且零重试；本机以同一CI版本实际生产构建。运行与完整边界见[交付收据](doc/evidence/2026-10-25/answer-draft-acceptance.json)。[113助教持久对话](doc/product/113-durable-assistant-conversations-and-history.md)规格已归档，业务待实施。完整目标仍在开发验收中，完成条件以 [开发计划](doc/product/03-development-plan.md) 为准。

## 已实现的主要路径

- 统一学习首页 `/learn`：恢复档案与学科，连接保存的评测、到期复测、计划核对、今日训练和课堂断点；家长与学生登录后直接进入。
- 成人课堂：60微课、182道课堂练习和60道另编单元情境题，两级私有提示、不会/跳过、首次答案、具体复盘和旧版恢复分别记录，见[Practice交付](doc/product/96-classroom-practice-and-progressive-help.md)。
- 课程项目：五个成人项目共15阶段，以及小学迁移活动；支持草稿、自评、证据引用、提交修订、人工复核与独立AI建议，见[项目交付](doc/product/97-versioned-course-projects.md)。
- 课程蓝图：编辑目标、选择已确认知识点和单次预算，审阅结构与来源缺口后创建；支持取消和确认回执恢复，见[蓝图交付](doc/product/95-course-blueprint-editor.md)。
- 资料课程 `/studio/source-courses`：成人私人文本/PDF及孩子授权资料，选页生成、蓝图审阅编辑、引用核对、课堂与练习、取消重试及旧断点；默认模型已用匿名英文材料真实调用，生成内容仍待人工审核，完整教学稿、选项/答案/帮助及引用可人工修订，创建者已见答案单独记录；见[资料课程交付](doc/product/98-source-backed-course-generation.md)和[编辑复核](doc/product/99-source-course-content-editor.md)。
- 家长注册、监护绑定、教师授权与撤销、独立学生学习码和设备撤销。
- 证据化学习记忆：当前范围、未知点、待验证原因、计划和复测由同一份可核对上下文驱动家长首页与助教。
- 课程进度、知识先修图、评测蓝图、断点作答、评分复核、证据报告与原因验证。
- 指导计划的确认、修订、暂停、每日训练、错题、间隔复测与前后复盘。
- 17类专用作答协议；图片和录音上传、恢复、规范化、授权读取及人工量规复核。
- 试卷检索、原卷与媒体查看、上传导入、PDF/OCR处理、候选审核与发布门禁。
- 教研对照素材缺口、年级汇总与齐备/待补筛选，按有效审核资格、不同结构和实际组题预算核查。
- 家庭资料下载与删除、持久任务、SQLite和PostgreSQL迁移、业务与媒体备份恢复。
- 助教绑定当前学习证据，模型不可用时返回明确的规则指导；确定性评分不依赖AI。

原创课程当前包含258个知识点、15758道唯一任务，258点均具有适配其证据类型的理解、执行和迁移对照结构。最近补齐英语一至六年级72点、3456题，以及五、六年级数学33点、1584题，见 [英语完整交付](doc/product/62-english-grade1-grade6-delivery.md) 和 [数学完整交付](doc/product/63-math-grade5-grade6-delivery.md)。三科当前原创点均达到素材结构与四题预算门槛。资产总量、教材登记数、原创任务数均不能代替全教材教学覆盖或真实学生测量效度验证。

教研工作台现显示258点齐备、0点有效素材缺口，并分别核对结构和四题组题预算；两库当前暖HTTP p95均低于500毫秒。后续验收转向教材逐课时映射、真实设备/人员、跨环境候选与最终需求闭环，见 [对照素材工作台交付](doc/product/52-material-coverage-delivery.md) 及最新数学收据。

GESP C++以独立认证轨道接入教研后台 `/admin/gesp`：整理1～8级114个候选知识点、3,132条待审核题目索引，并补充1～4级15单元教学衔接草案。支持分级检索、知识先修、原卷页码与来源核对；官网原卷、官方解析、公开镜像分别标识。隔离C++运行器已接入1～4级49个原创试点任务、98个概念/跟踪探针和162组隐藏测试；逐级提示、家长确认式指导计划及1/3/7/14日复测已形成独立证据闭环，辅助作答、首次实现和保持结果分开保存，隐藏测试不回传；教研工作台提供五门禁、内容指纹和版本化任务审核，未审核内容继续明确标为试点。完整1～4级课程仍待真人逐项审核，也不计入上述小学原创任务数。见 [GESP试点交付](doc/product/66-gesp-student-pilot-delivery.md)、[辅助指导闭环](doc/product/72-gesp-assisted-guidance-retention-delivery.md)、[试点内容审核工作台](doc/product/73-gesp-pilot-content-review-delivery.md)、[隔离运行器交付](doc/product/65-gesp-isolated-runner-delivery.md) 和 [G1～G5计划](doc/product/64-gesp-student-programming-development-plan.md)。

448条真实教材注册记录中112册已有章节；本机可用的307册三科完整PDF已迁入，其中语文12册（1601页）、数学87册（10061页）、英语208册（17941页），全部独立备份和哈希校验。523个语文课时均保留并生成待人工审核的映射候选；数学/英语当前有113/125条注册记录通过显式版本和年份证据安全绑定原卷，版本年份冲突、来源缺版本、候选不唯一或无候选时明确显示原因。没有逐课时页证据时不伪造页码。目录、完整正文来源与知识点映射分别审计，旧评测保留原版本。见 [教材目录交付](doc/product/37-reviewed-chinese-textbooks-delivery.md)、[完整语文教材源交付](doc/product/70-complete-chinese-textbook-source-and-mapping-candidates.md)、[主科完整教材源](doc/product/74-primary-source-textbook-migration-delivery.md) 与 [教材课时审核工作台](doc/product/71-textbook-review-workbench-delivery.md)。

## 本地运行

需要 Node.js 24.13+（24系列）、npm 11。录音处理还需要 `ffmpeg` 和 `ffprobe`；PDF/OCR/模型处理使用 Python 3.10+，依赖见 `scripts/processing/requirements.txt`。不启用这些处理能力时，普通评测仍可运行。

1. 复制 `.env.example` 为 `.env`，按需配置；不要提交密钥。
2. 执行 `npm ci`。
3. 执行 `npm run build`，构建共享契约、API、Web和本地公式字体。
4. 执行 `npm run dev`，或分别运行 `npm run dev:api`、`npm run dev:web`。
5. 打开 `http://127.0.0.1:3000/parent/login` 创建家长账号。

默认API端口4000、Web端口3000。Web用 `NEXT_PUBLIC_API_BASE_URL` 指定API地址；同站点反向代理部署时设为空。自定义来源还需配置 `CORS_ORIGINS`。管理员使用本地 `admin:create` 命令引导创建，详见 [运行与存储](doc/product/05-running-and-storage.md)。

默认业务存储为 `data/study-agent.sqlite3`，重启保留学习数据；可用 `STUDY_DATA_DIR` 改目录。设置 `STUDY_STORAGE=postgres` 和 `DATABASE_URL` 后使用PostgreSQL并自动迁移。原始大题库使用独立索引。早期Prisma脚手架保留在 `resources/legacy/prisma`，不参与运行和安装。

## 生产运行与验证

执行 `npm run build` 后，分别运行 `npm run start --workspace @study-agent/api`、`npm run start --workspace @study-agent/web`。正式部署应设置 `NODE_ENV=production`、同站点HTTPS和持久目录。可将 `STUDY_WORKER_ENABLED=false`，另行运行 `npm run worker --workspace @study-agent/api`。

运行检查：`npm test`、`npm run lint`、`npm run build`、`npm audit`。`npm run test:e2e` 会构建隔离的生产 Web 副本，在独立 SQLite 中执行 Chromium 学习旅程；资料课程生成使用明确的测试替身，真实模型调用另用 `node --env-file=.env scripts/qa/source-course-live.cjs` 验证。测试不覆盖守护服务的 `.next`；首次使用先运行 `npx playwright install chromium`。默认测试包含真实SQLite和媒体处理；PostgreSQL实机测试须显式配置专用 `study_agent_qa` 数据库。健康与就绪地址为 `/api/health`、`/api/ready`。

备份恢复命令、独立删除记录和运行边界见 [运行与存储](doc/product/05-running-and-storage.md)、[PostgreSQL恢复](doc/product/15-postgres-backup-delivery.md)、[家庭资料](doc/product/16-family-data-delivery.md)、[图片与录音](doc/product/18-student-media-delivery.md)。数据库、作答媒体与原始资产均需纳入恢复演练。

已完成的原有资产全量恢复见 [独立恢复证据](doc/product/32-full-recovery-delivery.md)；GESP原始档案现另有独立备份和空目录离线恢复证据，见 [GESP恢复交付](doc/product/67-gesp-backup-restore-delivery.md)。混合运算的除法先修与旧记录升级见 [关系修订](doc/product/42-authored-relation-release-delivery.md)。当前原创三科题族缺口已经清零，但教材课时逐项审核映射、当前候选跨环境、真实浏览器与录音、真实学生/教师、GESP多级内容审核与学生诊断闭环及原52项需求交叉验收仍需完成。规则估计尚无标准化常模，完整目标继续进行。

## 工程目录

`apps/web` 为Next.js界面，`apps/api` 为NestJS API与worker；`packages/contracts`、`packages/config`、`packages/ui` 提供共享契约、配置和界面组件。`resources` 保存版本化课程与历史资料，`scripts` 保存处理、资产、运维和验证工具；`doc/product` 保存需求、测量设计、计划及交付证据。
