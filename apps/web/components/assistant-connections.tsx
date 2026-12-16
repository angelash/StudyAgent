'use client';
import * as React from 'react';
import type { AssistantHistoryMessage, AssistantTurnView, XiaojiuModelOption } from '@study-agent/contracts';
import { apiBaseUrl } from '../lib/api';
import { modelTaskFailure, taskRequest } from '../lib/model-task-feedback';
import type { useXiaojiuModels } from './xiaojiu-model-picker';
import { useProjectModel, type ProjectCatalog } from './desktop-project-model';
import './assistant-connections.css';

const endpoint = '/ai/assistant/connections';
const plugin = 'personal-xiaojiu', codex = 'personal-codex', deepSeek = 'personal-deepseek';
const portalAnswer = 'personal-portal-answer', portalProject = 'personal-portal-project';
const portalLimit = 2400;
const labels = {
  [portalProject]: '小九工作台 · StudyAgent 项目',
  [portalAnswer]: '小九工作台 · 单轮',
  [plugin]: '小九 AI 插件 · 手动确认',
  [codex]: 'Codex · ChatGPT 授权',
  [deepSeek]: 'DeepSeek Flash · 个人 API',
};
type Route = keyof typeof labels | 'platform';
const routeKey = (owner: string) => 'study-agent.assistant.connection.' + encodeURIComponent(owner);
function savedRoute(owner: string) {
  try {
    const id = localStorage.getItem(routeKey(owner));
    if (id && (id === 'platform' || Object.hasOwn(labels, id))) return id as Route;
  } catch { /* Local preferences are optional. */ }
}

function missingConnection(id: keyof typeof labels): XiaojiuModelOption {
  return { id, label: labels[id] + ' · 暂不可用', catalogLabel: labels[id], description: '请刷新状态或改用其他服务。',
    providerKey: 'personal', provider: '个人连接', primary: false, default: false, inputModalities: ['text'] };
}
type Connections = {
  desktopCatalog?: ProjectCatalog | null;
  pairCode: string;
  paired: boolean;
  plugin: 'offline' | 'ready' | 'unpaired';
  portal: 'unpaired' | 'disabled' | 'offline' | 'unauthorized' | 'busy' | 'ready';
  portalProject: 'disabled' | 'local-only' | 'unmapped' | 'offline' | 'ready';
  codex: 'ready' | 'login-required' | 'unavailable' | 'unpaired';
  api: boolean;
  models: XiaojiuModelOption[];
};
type PlatformModels = ReturnType<typeof useXiaojiuModels>;

function local(url: URL) {
  return ['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
}

function localPageAndApi() {
  if (typeof window === 'undefined') return false;
  try { return local(new URL(window.location.href)) && local(new URL(apiBaseUrl + '/api', window.location.href)); }
  catch { return false; }
}

function projectTransport() {
  if (localPageAndApi()) return true;
  if (typeof window === 'undefined' || location.protocol !== 'https:') return false;
  try { return new URL(apiBaseUrl + '/api', location.href).origin === location.origin; }
  catch { return false; }
}

export function portalModel(id?: string | null) {
  return Boolean(id?.startsWith('personal-portal-'));
}

function questionBytes(question: string) { return new TextEncoder().encode(question.trim()).byteLength; }

export function allowPortalRequest(id: string, question: string, desktopModelId?: string) {
  if (!portalModel(id)) return true;
  if (!question.trim() || questionBytes(question) > portalLimit) return false;
  if (id === portalAnswer) return true;
  if (id !== portalProject || !projectTransport()) return false;
  return window.confirm('确认将本次问题发送到小九工作台的 StudyAgent 项目？\n\n' +
    `模型 ${desktopModelId ?? '跟随小九桌面'}\n\n` +
    '项目对话会保留在小九，可能使用本机工具、读取或修改项目文件。停止等待无法撤回已发出的指令。请确认内容可信且不含密钥或隐私。\n\n' + question.trim());
}

export function assistantReplyLabel(message: AssistantHistoryMessage) {
  const name = message.modelName || message.modelId;
  if (message.modelId === portalAnswer) return '小九工作台 · 单轮回答';
  if (message.modelId === portalProject) return message.modelName || '小九工作台 · StudyAgent 项目';
  if (message.modelId === plugin) return '小九 AI · StudyAgent 对话';
  if (message.modelId === codex || message.source === 'codex-web') return 'Codex · ChatGPT 网页授权';
  if (message.modelId === deepSeek) return 'DeepSeek · 个人 API';
  if (message.source === 'direct-api' || message.modelId?.startsWith('api-')) return (name || '模型') + ' · 平台 API';
  if (message.source === 'xiaojiu') return (name || '小九AI模型') + ' · 小九AI建议';
  if (message.source === 'openai') return 'AI建议，请结合具体表现核对';
  return message.source === 'rules' ? '根据学习记录给出的引导' : '已保存的对话';
}

export function assistantConnectionNotice(turn: AssistantTurnView) {
  if (turn.status === 'completed') return null;
  if (turn.task?.state === 'retry_wait') return '任务已保留，服务端会自动继续处理。无需重复发送。';
  if (turn.task?.errorCode === 'assistant_portal_uncertain')
    return '工作台可能已收到问题，但结果尚未确认。请先回到小九工作台核对，避免重复发送。';
  if (turn.task?.errorCode === 'assistant_portal_failed')
    return '小九工作台未完成本次回答。请先到工作台核对记录并刷新连接状态，确认需要再作为新问题编辑。';
  if (portalModel(turn.modelId) || portalModel(turn.requestedModelId)) {
    if (turn.status === 'cancelled' || turn.status === 'cancelling') return '停止等待不会中止工作台的处理。请先回到小九工作台核对，再决定是否重新提问。';
    if (turn.status === 'failed') return '请先到小九工作台核对本次记录，再决定是否作为新问题编辑。';
    return '正在等待小九工作台的回答。停止等待不会撤回问题，也不会中止工作台的操作。';
  }
  if (turn.modelId === plugin && (turn.status === 'running' || turn.status === 'queued'))
    return '请到小九 AI 的「StudyAgent 对话」插件确认本次提问，完成后回答会显示在这里。';
  switch (turn.task?.errorCode) {
    case 'assistant_plugin_declined': return '本次提问在小九 AI 中被拒绝。若要再次发送，请重试原任务。';
    case 'assistant_plugin_timeout': return '等待小九 AI 确认或返回回答超时。请检查插件状态后重试。';
    case 'assistant_plugin_offline': return '小九 AI 插件已离线。请重新打开「StudyAgent 对话」插件并刷新连接状态。';
    case 'assistant_connection_failed': return '模型连接失败。请检查连接与授权状态后重试。';
    default: return turn.status === 'failed' ? modelTaskFailure(turn.task?.errorCode) : null;
  }
}

function available(data: Connections, model: XiaojiuModelOption) {
  if (model.providerKey !== 'personal') return false;
  if (model.id === deepSeek) return data.api;
  if (model.id === portalAnswer) return data.paired && data.portal === 'ready';
  if (model.id === portalProject) return data.paired && data.portalProject === 'ready' && projectTransport();
  return data.paired && (model.id === plugin && data.plugin === 'ready' || model.id === codex && data.codex === 'ready');
}

function allowsKeySetup() {
  if (typeof window === 'undefined') return false;
  try {
    const safe = (url: URL) => url.protocol === 'https:' || local(url);
    return safe(new URL(window.location.href)) && safe(new URL(apiBaseUrl + '/api', window.location.href));
  } catch { return false; }
}

/** Private choices never flow through the shared model preference or become the platform default. */
export function useAssistantConnections(owner: string | null, platform: PlatformModels) {
  const [read, setRead] = React.useState<{ owner: string; data: Connections }>();
  const [choice, setChoice] = React.useState<{ owner: string; id?: Route }>();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const request = React.useRef<AbortController | null>(null);
  const data = owner && read?.owner === owner ? read.data : null;
  const personal = data?.models.filter(item => available(data, item))
    .map(item => item.id === plugin ? { ...item, label: labels[plugin] } : item) ?? [];
  const preferred = owner && choice?.owner === owner ? choice.id : undefined;
  const defaultProject = !preferred && personal.some(item => item.id === portalProject);
  const route = defaultProject ? portalProject : preferred;
  const selected = route && route !== 'platform' ? personal.find(item => item.id === route) ?? missingConnection(route) : null;
  const projectModel = useProjectModel(owner, selected?.id === portalProject, data?.desktopCatalog, platform.catalog, 'assistant');
  const unavailable = !!selected && !personal.some(item => item.id === selected.id);
  const remember = React.useCallback((id: Route) => {
    if (!owner) return;
    setChoice({ owner, id });
    try { localStorage.setItem(routeKey(owner), id); } catch { /* Keep the in-memory choice. */ }
  }, [owner]);
  // Pin even the first successful project selection. Losing its grant must never redirect a draft.
  React.useEffect(() => { if (defaultProject) remember(portalProject); }, [defaultProject, remember]);
  const { reload } = platform;
  const update = React.useCallback(async (key?: string | null, refreshDirectory = false) => {
    if (!owner || request.current) return;
    if (key !== undefined && !allowsKeySetup()) { setError('请在本机或 HTTPS 页面设置密钥。'); return; }
    if (key && !/^[\x21-\x7e]{8,4096}$/.test(key)) { setError('请填写 8 至 4096 个可见英文字符，不含空格。'); return; }
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const options = { signal, headers: { 'X-Study-Actor': owner }, cache: 'no-store', redirect: 'error' } as const;
    setBusy(true); setError(''); setNotice('');
    const directory = refreshDirectory ? reload() : undefined;
    try {
      if (key !== undefined) {
        const saved = await taskRequest<{ configured: boolean }>(endpoint + '/deepseek', {
          ...options, method: 'POST', body: JSON.stringify({ key }),
        });
        if (signal.aborted) return;
        if (saved.configured !== Boolean(key)) throw Error();
      }
      const value = await taskRequest<Connections>(endpoint, options);
      if (signal.aborted) return;
      if (!Array.isArray(value?.models) || !/^[a-f0-9]{32}$/.test(value.pairCode)) throw Error();
      setRead({ owner, data: value });
      if (key) {
        const model = value.models.find(item => item.id === deepSeek && available(value, item));
        if (!model) throw Error();
        remember(deepSeek);
        setNotice('已选用个人 DeepSeek API。发送首条问题时将验证密钥。');
      } else if (key === null) setNotice('个人 DeepSeek 密钥已清除。请选择其他服务或重新配置。');
      return value;
    } catch {
      if (signal.aborted) return;
      setRead(undefined);
      setError(key === undefined ? '暂时无法读取个人连接，请刷新状态。' : '未能确认密钥设置，请刷新状态后再试。');
    } finally {
      await directory;
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  }, [owner, reload, remember]);
  React.useEffect(() => {
    setRead(undefined); setChoice(owner ? { owner, id: savedRoute(owner) } : undefined);
    setError(''); setNotice(''); setBusy(false);
    if (!owner) return;
    void update();
    const refresh = () => { if (!document.hidden) void update(); };
    const timer = window.setInterval(refresh, 90_000);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.clearInterval(timer);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', refresh);
      request.current?.abort(); request.current = null;
    };
  }, [owner, update]);

  async function verify(id: string, desktopModelId?: string) {
    if (!owner) throw Error('请回到本人独立助教后核对模型连接。');
    const fresh = await update();
    if (!fresh || !fresh.models.some(item => item.id === id && available(fresh, item)))
      throw Error('暂时无法确认原连接，请刷新状态或改用其他服务。本次未发送。');
    if (desktopModelId && (id !== portalProject || !fresh.desktopCatalog?.models.some(item => item.id === desktopModelId && item.available)))
      throw Error('原选的小九型号暂不可用，请刷新连接或重新选择。本次未发送。');
  }
  function choose(id: string) {
    if (busy && data) return;
    const model = personal.find(item => item.id === id);
    if (model && Object.hasOwn(labels, id)) remember(id as Route);
    else if (!id.startsWith('personal-')) { remember('platform'); platform.setModelId(id); }
    setNotice('');
  }
  function reset() { remember('platform'); setNotice(''); }
  function restore(turn: AssistantTurnView) {
    const id = turn.modelId ?? turn.requestedModelId;
    if (!id) return;
    if (Object.hasOwn(labels, id)) {
      remember(id as Route);
      if (id === portalProject) projectModel.restore(turn.desktopModelId ?? '');
    } else if (!id.startsWith('personal-')) {
      remember('platform');
      platform.setModelId(id);
    }
  }
  // Keep an unavailable choice visible. Switching a draft to a different destination must be explicit.
  const options = unavailable && selected ? [selected, ...personal] : personal;
  const catalog = platform.catalog
    ? { ...platform.catalog, models: [...options, ...platform.catalog.models] }
    : options.length ? { defaultModel: '', models: options } : null;
  const models: PlatformModels = owner ? {
    ...platform, catalog, modelId: selected?.id ?? platform.modelId, setModelId: choose,
    available: !busy && (selected ? !unavailable && projectModel.valid : Boolean(data || preferred === 'platform') && platform.available),
  } : platform;
  return { models, data, personal, selected, unavailable, busy, error, notice, update, choose, reset, projectModel, verify, restore };
}

function Command({ text }: { text: string }) {
  const [result, setResult] = React.useState('');
  async function copy() {
    try { await navigator.clipboard.writeText(text); setResult('已复制'); }
    catch { setResult('请手动复制'); }
  }
  return <div className="sa-connection-command">
    <code>{text}</code>
    <button type="button" onClick={() => void copy()}>{result || '复制命令'}</button>
  </div>;
}

function PortalOptions({ data, action }: { data: Connections; action: (id: string, label: string) => React.ReactNode }) {
  const portal = data.paired ? data.portal ?? 'disabled' : 'unpaired';
  const status = {
    unpaired: '待配对', disabled: '未启用', offline: '工作台离线', unauthorized: '授权不可用', busy: '工作台忙碌', ready: '可选用',
  }[portal];
  const localOnly = !projectTransport() || data.portalProject === 'local-only';
  const project = localOnly ? 'local-only' : data.portalProject ?? 'disabled';
  const projectStatus = {
    disabled: '未启用', 'local-only': '仅限本机直连', unmapped: '未匹配项目', offline: '项目离线', ready: '可选用',
  }[project];
  const bind = 'npm run ai:bind -- ' + data.pairCode;
  return <>
    <div className="sa-connection-row">
      <div className="sa-connection-line"><strong>小九工作台 · StudyAgent 项目</strong>
        <span data-ready={project === 'ready'}>{projectStatus}</span>{action(portalProject, '小九工作台 StudyAgent 项目')}
      </div>
      <p>每次确认后只发送当前问题。对话保留在小九，可能使用本机工具或修改文件。</p>
      {!projectTransport() && <p>请从本机或同一站点的 HTTPS 页面访问。</p>}
      {projectTransport() && (project === 'disabled' || project === 'local-only') && <>
        <p>在服务电脑的项目目录，用运行服务的账号执行下方命令，再刷新状态。
          {localPageAndApi() ? '仅限本机发起项目对话。' : '允许本人通过 HTTPS 发起项目对话。'}
          这会替换原独立助教配对，同时开通单轮回答、小九插件和 Codex，教学授权保持不变。</p>
        <Command text={bind + (localPageAndApi() ? ' --portal-project' : ' --portal-project-https')}/>
      </>}
      {project === 'unmapped' && <p>请在小九工作台添加对应的 StudyAgent 项目，再刷新状态。</p>}
      {project === 'offline' && <p>请检查小九工作台和项目是否在线，再刷新状态。</p>}
    </div>
    <div className="sa-connection-row">
      <div className="sa-connection-line"><strong>小九工作台 · 单轮</strong>
        <span data-ready={portal === 'ready'}>{status}</span>{action(portalAnswer, '小九工作台单轮回答')}
      </div>
      <p>只发送当前问题，在这里查看回答。小九侧栏不会新建项目对话。</p>
      {(portal === 'unpaired' || portal === 'disabled') && <details className="sa-connection-binding">
        <summary>仅开通单轮回答、小九插件和 Codex</summary>
        <p>在服务电脑的项目目录执行后刷新状态。此操作会替换原独立助教配对，关闭助教项目对话。</p>
        <Command text={bind + ' --portal'}/>
      </details>}
      {portal === 'offline' && <p role="status">请在本机打开小九工作台，再刷新状态。</p>}
      {portal === 'unauthorized' && <p role="alert">请在本机检查小九工作台登录与接口授权，再刷新状态。</p>}
      {portal === 'busy' && <p role="status">单轮回答正在处理其他请求，请等待完成后刷新状态。</p>}
    </div>
    {data.paired && <details className="sa-connection-binding">
      <summary>已配对 · 查看解绑方式</summary>
      <p>执行后刷新状态。该命令会一并取消教学、独立助教、小九插件和 Codex 配对，保留已有对话与本机登录。</p>
      <Command text="npm run ai:bind -- off"/>
    </details>}
  </>;
}

function Scope({ id, question }: { id: string; question: string }) {
  if (portalModel(id)) {
    const length = questionBytes(question);
    return <div className="sa-portal-scope" data-project={id === portalProject}>
      <p>{id === portalProject ? '每次确认后发送到 StudyAgent 项目，可能使用本机工具。' : '单轮回答不会在小九侧栏新建对话。'}
        只发送当前问题。停止等待无法撤回请求，失败后不会切换模型。</p>
      <span role={length > portalLimit ? 'alert' : undefined}>{length} / {portalLimit} UTF-8 字节{length > portalLimit && '，请缩短问题后发送。'}</span>
    </div>;
  }
  return <p className="sa-connection-scope">{id === plugin
    ? '仅发送当前问题。请在「StudyAgent 对话」插件确认。小九 AI 会保留对话，并可能使用本机工具。'
    : '仅发送当前问题和本次对话中使用同一连接的近期消息。'}</p>;
}

export function AssistantConnections({ state, question }: { state: ReturnType<typeof useAssistantConnections>; question: string }) {
  const { data, selected, unavailable, busy, error, notice, choose, update, reset, personal } = state;
  const [open, setOpen] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null);
  const panelId = React.useId();
  const pluginStatus = data?.plugin === 'ready' ? '插件在线' : data?.paired ? '插件离线' : '待配对';
  const codexStatus = data?.codex === 'ready' ? '已登录' : data?.codex === 'login-required' ? '待登录' : data?.paired ? '暂不可用' : '待配对';
  function action(id: string, label: string) {
    return personal.some(item => item.id === id) && <button type="button" aria-pressed={selected?.id === id} disabled={busy}
      aria-label={'使用' + label} onClick={() => choose(id)}>{selected?.id === id ? '已选用' : '选用'}</button>;
  }
  function save(e: React.FormEvent) {
    e.preventDefault();
    if (!input.current || busy) return;
    const key = input.current.value.trim();
    input.current.value = '';
    if (key) void update(key);
  }
  return <section className="sa-connections" aria-label="个人模型连接" data-open={open}>
    <div className="sa-connection-bar">
      <button type="button" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(v => !v)}>
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M9 15l6-6M6.5 12.5l-1 1a4 4 0 0 0 5.7 5.7l3.4-3.4a4 4 0 0 0 0-5.7M17.5 11.5l1-1a4 4 0 0 0-5.7-5.7L9.4 8.2a4 4 0 0 0 0 5.7"/>
        </svg>
        模型连接<span aria-hidden="true">{open ? '⌃' : '⌄'}</span>
      </button>
      <span>{selected?.label || (busy ? '正在核对连接…' : data?.paired ? '可切换小九、Codex 或 DeepSeek' : '首次使用小九项目，请在此配对')}</span>
      {(selected || error) && <button type="button" onClick={reset} disabled={busy}>改用平台模型</button>}
    </div>
    {state.projectModel.field}
    {error && <p role="alert">{error}</p>}
    {unavailable && !error && !busy && <p role="alert">当前连接不可用。请打开模型连接刷新状态或选择其他服务。</p>}
    {selected && !unavailable && <Scope id={selected.id} question={question}/>}
    <div id={panelId} hidden={!open}>
      {open && <div className="sa-connection-panel">
        <div className="sa-connection-line">
          <p>仅用于本人独立助教。配对后优先使用小九项目，本机记住你选择的服务和型号。</p>
          <button type="button" disabled={busy} onClick={() => void update(undefined, true)}
            title="同时重新读取平台模型目录">{busy ? '正在更新…' : '刷新状态'}</button>
        </div>
        {notice && <p role="status">{notice}</p>}
        {data && <>
          <PortalOptions data={data} action={action}/>
          <div className="sa-connection-row">
            <div className="sa-connection-line"><strong>小九 AI 插件</strong><span data-ready={data.plugin === 'ready'}>{pluginStatus}</span>{action(plugin, '小九 AI')}</div>
            <p>在小九 AI 中添加 StudyAgent 项目，从文件夹导入 <code>scripts/xiaojiu-plugin/dist</code>，打开「StudyAgent 对话」插件后刷新状态。每次只发送当前问题，需在小九确认。</p>
          </div>
          <div className="sa-connection-row">
            <div className="sa-connection-line"><strong>Codex</strong><span data-ready={data.codex === 'ready'}>{codexStatus}</span>{action(codex, 'Codex')}</div>
            {data.codex !== 'ready' && <><p>在同一台电脑的项目目录执行命令，完成 ChatGPT 网页授权后刷新状态。</p><Command text="npm run ai:codex-login"/></>}
          </div>
          <div className="sa-connection-row">
            <div className="sa-connection-line"><strong>DeepSeek API</strong><span data-ready={data.api}>{data.api ? '已配置' : '无需配对'}</span>{action(deepSeek, '个人 DeepSeek API')}</div>
            <p>只填 API Key 即可。密钥仅在服务端内存中保留，最长 8 小时，服务重启即失效。调用费用由你的 DeepSeek 账户承担。</p>
            {allowsKeySetup() ? <form onSubmit={save} autoComplete="off">
              <input ref={input} aria-label="DeepSeek API Key" placeholder={data.api ? '填写新 Key 以替换' : '输入 DeepSeek API Key'}
                type="password" autoComplete="off" spellCheck={false} required minLength={8} maxLength={4096} disabled={busy}/>
              <button type="submit" disabled={busy}>{data.api ? '替换并选用' : '配置并选用'}</button>
              {data.api && <button type="button" disabled={busy} onClick={() => { if (input.current) input.current.value = ''; void update(null); }}>清除密钥</button>}
            </form> : <p role="status">请在本机或 HTTPS 页面设置密钥，API 地址也需要使用 HTTPS 或本机回环地址。</p>}
          </div>
        </>}
      </div>}
    </div>
  </section>;
}
