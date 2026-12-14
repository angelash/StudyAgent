# 未成年档案与模型文字检查清单

用于核查 [232 第 8 块](../product/232-hyperknow-shell-and-teaching-loop-redesign.md)。下列路径均相对 `apps/api/src/modules/`。这里只记录代码路径与回归入口，执行结果以同次隔离测试日志为准。

## 档案与外发范围

- `ai/learner-audience.ts` 仅把明确无档案的独立学习（`studentId === null`）与明确设置 `minor: false` 的档案按成人处理。缺字段、读不到、空标识和查无档案均从严。
- 档案开关控制输出检查和检索范围。账号、监护关系、当前学习权限、原始会话和任务的授权仍由各入口核对。个人连接仅限成人独立助教。没有新增独立的全局外发同意开关。
- `ai/teaching-output-guard.ts` 检查实际可见的文字、表格、文本答案和公式中的文字。识别时处理全半角、零宽字符、装饰符号、表情和跨字段拆词。检查结果只含规则版本及分类。比较用的文字不写回正文，不改变历史指纹。

## 模型文字路径

| 入口 | 权限与检查位置 | 定向测试入口 |
| --- | --- | --- |
| 助教对话 | `ai/assistant-turn.service.ts` 的 `assistantAuthority` 核对原会话、监护和学习版本。`ai/ai.service.ts` 的 `renderAssistant` 读取档案，`publishAssistant` 在写消息前按当前档案复查，包括规则引用的正文 | `assistant-turn.integration`、`assistant-lecture.integration` |
| 课堂插问及草稿 | `learning/classroom-turn-worker.service.ts` 调用前与提交时核对授权，检查回答和板书。`classroom-turn-drafts.ts` 保留末尾一段文字，检查可见部分与完整包，拒绝后停止展示草稿。`classroom-turn.service.ts` 在档案收紧后隐藏原成人草稿。旧同步入口为 `classroom.service.ts` | `classroom-turn-drafts`、`classroom-turn.integration` |
| 主题白板、助教白板及白板提问 | `learning/topic-whiteboard-worker.service.ts` 在每次保存前检查原稿、正文与复核问题。`whiteboard-question-worker.service.ts` 检查实际口述和板书 | `topic-whiteboard.integration`、`whiteboard-question.integration` |
| 助教练习、摸底和单元核查 | `learning/assistant-teaching-worker.service.ts`、`source-course-check-worker.service.ts` 核对权限，检查首次稿、复核输入、修订和问题，发布前复查 | `assistant-teaching.integration`、`source-course-check.integration` |
| 主题检索与追问 | `learning/course-craft-worker.service.ts` 使用原会话和档案权限。`course-craft-research.service.ts` 在规划、实际检索和处理结果间复核，先检查关键词和明显私人标识，再检查摘要与追问 | `course-craft-research`、`course-craft.integration` |
| 蓝图与普通资料课 | `learning/source-course-worker.service.ts` 每个阶段核对课程访问权限，主题课程还核对原生成授权。蓝图在进入确认页前检查，首稿、复核、恢复点和完成稿分别检查 | `course-craft.integration`、`source-course.integration` |
| 长材料 | `learning/source-course-compiler.service.ts` 每个检查点核对课程权限及材料版本。索引、分组计划、首稿和复核在保存与复用时检查，合并后再检查课程正文 | `source-course-compilation.integration` |
| 项目建议 | `learning/course-project.service.ts` 仅项目作者能提交，检查建议文字后才追加记录 | `course-project.integration` |
| 教学工具与学习指导 | `ai/teaching-tool-worker.service.ts` 检查成人教师草稿。`diagnostics/guidance-model-worker.service.ts` 按实际学习者检查。旧评估分析和提示入口在 `ai/ai.service.ts` 没有可核实的档案时从严 | `teaching-tool`、`guidance-model` |

## 反馈、复核与撤回

在普通助教的单条回答下点「反馈这条回答」，选择内容有误、内容不安全或涉及隐私。服务按登录身份和会话重新查原文。用户提交的额外正文会被拒绝。复核队列只对管理员开放，按提交时间列出最多 100 条待办，提供回答内容、分类、时间和处理标识。原回答中包含的引文也会显示。管理员在「管理 → 统计分析」中核对后选择恢复或撤回，处理人和时间随原记录留存。统计摘要隐藏助教内容。

待审及已撤回的回答在会话、检索和个人导出中只保留状态与定位信息。新请求排除该问答，已排队的关联请求在执行和提交前复查。小九桌面持有独立历史，后续请求避开含此类回答的项目对话。撤回不会删除桌面消息、用户此前保存的笔记、已提交的作答或既有评分。历史转存和外部副本需分别核查。合成用例见 `assistant-turn.integration.test.ts` 与 `assistant-reply-reviews.spec.ts`。

## 媒体与子进程

| 入口 | 约束和复验 |
|---|---|
| PDF 与项目文件 | 只允许必要运行时变量与受控工作目录。Python 文档处理忽略外部启动变量，核对授权、页图与结构化回执，超时终止进程树。见 `project-file.integration`、`codex-pdf-structure` |
| 课堂旁白、语音识别 | 发声前核对文本和授权，检查录音大小和格式，识别结果经检查后返回。客户端限制录音时长。见 `classroom`、`media-normalization` |
| 课堂图像与 Codex | 图像请求检查提示文字，子进程显式选择运行环境，个人授权和项目资料隔离。见 `child-environment`、`classroom-image`、`codex-web` |

真实 FFmpeg 解码与进程终止可在本机验证。模拟服务仅覆盖协议和错误路径。文字检查无法理解音频语义或图像像素。可信宿主程序仍有其操作系统权限，收窄子进程环境不提供操作系统沙箱。

## 验收边界

文字规则能覆盖测试列出的模式，仍可能漏掉改写、谐音或上下文暗示，也可能误拦科普和反例。隐私模式检查不能保证识别所有人名、地址或身份信息。外部请求发出后的权限撤销可以阻止后续步骤或发布，无法收回已经发出的内容。历史记录不批量重写。上述测试使用合成档案和受控模型，无法证明真实供应商行为或学生学习效果。变更涉及 AI 安全，生产发布需单独确认。
