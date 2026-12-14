# StudyAgent 个人模型连接

入口在首页的「我自己 · 独立学习」→「Instant Assistance」→「模型连接」。个人连接由当前成人主动选用，仅处理独立助教提问。学生、讲座、作答、课堂、课程和批量任务不能选用个人连接。旧网关、独立小九插件、Codex 登录和 API 各自授权，失败不改投另一条线路。

| 选择 | 如何启用 | 对话保留位置 |
|---|---|---|
| 小九 AI · StudyAgent 项目 | 电脑安装并打开插件，配对后选用，每条问题在小九确认 | 小九项目中有可见会话，回答通过检查后也写入 StudyAgent 原对话 |
| Codex · ChatGPT 授权 | 主机配对后运行网页授权命令，刷新后选用 | StudyAgent 对话。使用 Codex 官方 CLI 临时会话 |
| DeepSeek Flash · 个人 API | 输入一个 DeepSeek Key，点击「配置并选用」 | StudyAgent 对话。个人 Key 在 API 进程内存中最多保存 8 小时 |
| 平台模型 API | 由运行服务的管理员配置，见本文末尾 | 沿用对应业务任务的保存方式，适用于共用模型选择器的结构化文字生成 |

## 小九 AI 项目会话

使用随桌面版 1.10.2 提供的公开插件接口。原网关直连曾返回客户端无权调用，项目会话走小九宿主的 `workspaces.list`、`sessions.start`、`sessions.send` 和 `sessions.read`。既有小九模型列表和 Auto 继续表示平台选项。要看到项目会话，请明确选择「小九 AI · StudyAgent 项目」。

1. 在运行 StudyAgent API 的同一台电脑和同一系统用户下打开小九 AI，确认已添加实际的 StudyAgent 项目目录。默认使用项目根目录，特殊部署可用服务端 `STUDY_XIAOJIU_PROJECT` 指定绝对路径。目录名须为 StudyAgent，真实路径只对应一个可见项目。
2. 已有构建时直接导入。全新检出时先运行下列命令，使用本机安装的小九公开 SDK。详见[插件说明](../../scripts/xiaojiu-plugin/README.md)。

```powershell
npm ci --prefix scripts/xiaojiu-plugin
npm run build --prefix scripts/xiaojiu-plugin
npm test --prefix scripts/xiaojiu-plugin
```

3. 在小九 AI 打开「技能 · 连接器 · 插件」→「插件」→「导入插件」→「从文件夹导入」，选择 `scripts/xiaojiu-plugin/dist`。本人审阅项目与会话权限后安装，打开「StudyAgent 对话」。保留该目录。更新插件后通过插件卡片刷新。
4. 可以在项目根目录直接运行 `npm run ai:check-xiaojiu`。该自检无需登录 StudyAgent 或绑定账号。只会提交一道带随机标记的合成加法题。在插件核对问题并确认，检查项目下的可见会话和自检输出。自检只验证插件到小九的路径，不验证业务数据库。
5. 正式使用时，在网页的「模型连接」复制当前账号的 `npm run ai:bind -- <配对码>` 命令。确认是自己的账号，在运行 API 的主机项目根目录执行。此操作将本机小九与 Codex 两个个人入口同时指向这一账号，替换此前配对，配对码不能在网页申请本机授权。解绑运行 `npm run ai:bind -- off`。
6. 网页点击「刷新状态」，选择小九，再发送一个问题。在插件内审阅完整原文与路径，确认后在目标项目创建「StudyAgent · 学习对话」会话。再次提问会复用当前插件实例中上一次成功的会话。插件重启、拒绝或失败后可能产生新会话。以相应轮次的最终输出为准，单轮等待最多 5 分钟。回答超过 4000 字符或未通过教学检查时请回小九查看原记录。

小九收到当前问题，不复制网页中的历史、档案或答卷。项目会话会使用小九现有的项目上下文和授权，可能调用本机工具。拒绝不明来源的问题，不发送密钥、敏感资料或要求执行本机操作的内容。点击取消会请求停止对应轮次，不会撤销小九已经执行的操作或删除已保存的会话。回复回传前小九会先按照自身设置处理和显示内容。

临时交换目录为系统用户主目录下的 `.studyagent-xiaojiu`。插件仅通过本机文件接收预览和回写结果，不开监听端口。问题文件与回执正常结束时清理，意外停机可能留下临时文件。仅在可信单用户系统中启用。配对、应用登录、工作进程和插件必须属于同一预期运行环境。不要把桌面连接作为共享或公开的模型网关。

## Codex 网页授权

本机安装支持 ChatGPT 登录的官方 Codex CLI。完成上面的本机配对后，在服务主机的交互终端执行以下命令。

```powershell
npm run ai:codex-login
npm run ai:codex-login -- status
```

第一条通过官方 CLI 启动登录，本人完成浏览器授权。第二条只核对登录方法。回到网页刷新状态并选用 Codex，发送一条合成问题以核对配额及完整回复。退出执行 `npm run ai:codex-login -- logout`。网页版登录不会把 ChatGPT 订阅换成 API Key，组织权限、网络和账号额度仍影响调用。

独立授权目录默认为用户主目录下的 `.studyagent-codex`，与个人 Codex 和小九配置分离。该目录内的登录文件是敏感凭据，不上传、不复制到仓库。可通过服务端 `STUDY_CODEX_WEB_HOME` 和 `STUDY_CODEX_WEB_COMMAND` 指定专用绝对路径。服务端只在本人账号下执行固定的非交互文字请求，使用临时空目录、只读沙箱与禁用工具的参数，不接受网页传入命令、路径、模型配置或登录凭据。自动化批量工作优先使用独立 API 授权。参见 [Codex 登录](https://learn.chatgpt.com/docs/auth)和[非交互执行](https://learn.chatgpt.com/docs/non-interactive-mode)。

## DeepSeek 与常规模型 API

**个人使用。** 打开「模型连接」，在「DeepSeek API」输入一个 Key 并选用。默认使用 [DeepSeek 官方 Chat Completions](https://api-docs.deepseek.com/zh-cn/) 和 `deepseek-flash`。使用本机回环地址或已正确配置可信反向代理的 HTTPS 站点。密钥以明文进入受信任的 API 进程内存，提交后清空输入框，网页不保存，接口不回显，任务与数据库不保存。按 StudyAgent 账号共享当前进程内的临时授权，退出网页不会自动清除，换设备或共享账号前点击「清除密钥」。服务重启、8 小时到期或清除后需重新填写。多进程环境须保证接收配置和执行任务的进程一致。费用由调用账号承担。

**平台使用。** 只设置服务端 `DEEPSEEK_API_KEY` 即会增加 DeepSeek Flash API 模型。若旧网关同时开启，默认仍使用既有设置。管理员明确设置 `STUDY_API_DEFAULT=true` 后才将 API 指定为平台默认。旧网关关闭且已配置平台 API 时，API 是唯一平台选项。选用自定义兼容服务时同时指定 `STUDY_API_BASE_URL`、`STUDY_API_MODEL` 和 `STUDY_API_KEY`，地址填到 API 根路径，程序会追加 `/chat/completions`。非官方地址不会使用个人或平台 DeepSeek Key。仅接受 HTTPS 和回环 HTTP，不跟随重定向。改动配置需在核对进程归属和发布条件后加载，不能在网页指定任意下游地址。

平台 API 使用原有模型选择器与服务端校验，支持 JSON 输出、取消及课堂流式文字。服务需支持 [JSON 模式](https://api-docs.deepseek.com/zh-cn/guides/json_mode/) 和相应流协议。PDF 复核、图片、语音、原有独立的 OpenAI 功能各自配置。模型列表、配对状态和网页登录都不能代替真实生成成功的证据。

## 验收与回退

- [本地联调脚本](../../scripts/qa/verify-assistant-connections.cjs)在已构建的主项目和已构建的插件下通过 `npm run qa:assistant-connections` 运行。使用临时系统用户目录、隔离 SQLite、真实 Nest 接口与任务处理，模拟小九宿主和 DeepSeek 响应，不使用真实凭据。
- 登录两个临时成人账号。检查配对不串号，问题不自动发送，重复提交不重复创建，拒绝、超时和撤权无新回答，聊天记录不跨个人通道自动转送。恢复后先核对旧任务，避免重复计费。
- 发布前需核对精确提交的所有 CI 检查，取得关于持久化字段、桌面配对和 AI 外发范围的当次确认。回退前先停止新请求，排空或取消在途个人任务，清除 Key、解绑并停用插件，按需退出独立授权。撤销平台配置后恢复已备份版本。保留已写入的对话，先在副本上核对旧版本读取新增来源字段的兼容性。
