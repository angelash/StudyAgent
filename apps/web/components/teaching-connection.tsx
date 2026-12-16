'use client';
import * as React from 'react';
import type { XiaojiuModelCatalog, XiaojiuModelOption } from '@study-agent/contracts';
import { apiBaseUrl } from '../lib/api';
import { taskRequest } from '../lib/model-task-feedback';
import { useSessionUser } from '../lib/session-user';
import { modelInDirectory } from './xiaojiu-model-picker';
import { useProjectModel, type ProjectCatalog } from './desktop-project-model';
import { teachingConsent, teachingDisclosure, teachingProject, teachingProjectName, teachingTransport, type TeachingScope } from '../lib/teaching-project';
import './teaching-connection.css';

const states = {
  unpaired: '未配对', disabled: '未开启教学授权', unauthorized: '工作台授权失效',
  offline: '工作台离线', busy: '工作台忙，请稍后刷新', unmapped: '请核对工作台的 StudyAgent 项目和桌面映射',
  ready: '已配对，可选用', insecure: '请使用 HTTPS 或本机地址访问网页和 API',
  loading: '正在检查', unavailable: '暂时无法核对授权',
};
type Status = keyof typeof states;
type Receipt = { owner: string; status: Status; code?: string; desktopCatalog?: ProjectCatalog | null };
const option: XiaojiuModelOption = {
  id: teachingProject, label: teachingProjectName, catalogLabel: teachingProjectName, provider: '个人连接',
  providerKey: 'personal', primary: false, default: false, description: '仅限已授权的成人教学操作', inputModalities: ['text'],
};

export function useTeachingConnection(ownerId: string, scope: TeachingScope,
  platform: { catalog: XiaojiuModelCatalog | null; modelId: string; setModelId: (id: string) => void; reload: () => Promise<void> }) {
  const identity = useSessionUser();
  const owner = identity?.id === ownerId && !identity.studentId && ['admin', 'parent'].includes(identity.role) ? ownerId : '';
  const [receipt, setReceipt] = React.useState<Receipt>();
  const [preference, setPreference] = React.useState<{ owner: string; project: boolean }>();
  const [refreshing, setRefreshing] = React.useState(false);
  const { reload } = platform;
  const accessKey = 'study-agent.teaching-service.' + encodeURIComponent(owner);
  const previous = React.useMemo(() => {
    try { return owner ? localStorage.getItem(accessKey) : null; } catch { return null; }
  }, [accessKey, owner]);
  const current = React.useRef<AbortController | null>(null);
  const read = React.useCallback(async (manual = false): Promise<Receipt> => {
    if (!owner || !teachingTransport(window.location.href, apiBaseUrl)) return { owner, status: 'insecure' };
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setRefreshing(true);
    const check = taskRequest<{ teachingPortalProject: Status; pairCode: string; desktopCatalog?: ProjectCatalog | null }>(
      '/ai/assistant/connections', { signal: controller.signal, cache: 'no-store', headers: { 'X-Study-Actor': owner } },
    ).catch(() => null);
    const [data] = await Promise.all([check, manual ? reload() : undefined]);
    if (controller.signal.aborted) return { owner, status: 'unavailable' };
    const status = data && Object.hasOwn(states, data.teachingPortalProject) ? data.teachingPortalProject : 'unavailable';
    const code = data && /^[a-f0-9]{32}$/.test(data.pairCode) ? data.pairCode : undefined;
    const next = { owner, status, code, desktopCatalog: data?.desktopCatalog };
    current.current = null;
    setRefreshing(false);
    setReceipt(next);
    if (status === 'ready') {
      // Once selected, loss of a grant must never silently route a question through the gateway.
      setPreference(old => old?.owner === owner ? old : { owner, project: previous !== 'platform' });
      try { if (!localStorage.getItem(accessKey)) localStorage.setItem(accessKey, 'project'); } catch { /* Optional. */ }
    }
    return next;
  }, [owner, reload, accessKey, previous]);
  React.useEffect(() => {
    if (!owner) { setReceipt(undefined); setPreference(undefined); return; }
    if (!teachingTransport(window.location.href, apiBaseUrl)) { setReceipt({ owner, status: 'insecure' }); return; }
    let at = Date.now();
    const refresh = (force: boolean) => {
      if (document.visibilityState !== 'hidden' && !current.current && (force || Date.now() - at > 15_000)) {
        at = Date.now();
        void read();
      }
    };
    void read();
    const focus = () => refresh(false);
    const online = () => refresh(true);
    const timer = window.setInterval(focus, 90_000);
    window.addEventListener('focus', focus);
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', focus);
    return () => {
      current.current?.abort();
      current.current = null;
      window.clearInterval(timer);
      window.removeEventListener('focus', focus);
      window.removeEventListener('online', online);
      document.removeEventListener('visibilitychange', focus);
    };
  }, [owner, read]);

  const live = owner && receipt?.owner === owner ? receipt : undefined;
  const status = live?.status ?? 'loading', ready = status === 'ready';
  const selected = Boolean(owner && (preference?.owner === owner ? preference.project : previous === 'project'));
  const checking = selected && status === 'loading';
  const model = useProjectModel(owner, selected, live?.desktopCatalog, platform.catalog, 'teaching', checking);
  const catalog = ready || checking
    ? { ...(platform.catalog ?? { defaultModel: '' }), models: [option, ...(platform.catalog?.models ?? [])] } : platform.catalog;
  function setModelId(id: string) {
    if (!owner) { platform.setModelId(id); return; }
    const project = id === teachingProject;
    setPreference({ owner, project });
    try { localStorage.setItem(accessKey, project ? 'project' : 'platform'); } catch { /* In memory. */ }
    if (!project) platform.setModelId(id);
  }
  function restoreProjectModel(id: string) {
    setModelId(teachingProject);
    model.restore(id);
  }
  async function verifyProjectModel(id = model.desktopModelId ?? '') {
    const verified = await read();
    if (verified.status !== 'ready') throw Error('小九教学连接 · ' + states[verified.status] + '。未发送，请核对连接。');
    if (id && !verified.desktopCatalog?.models.some(item => item.id === id && item.available))
      throw Error('指定的小九项目模型暂不可用。未发送，请刷新教学连接或重新选择型号。');
  }
  function authorize(text: string, action: string) {
    if (!ready || !owner || !teachingTransport(window.location.href, apiBaseUrl))
      throw Error('请在“小九教学连接”中核对授权并刷新状态，再发送到小九。');
    return teachingConsent(scope, owner, text, action, prompt => window.confirm(prompt));
  }
  const panel = !owner ? null : <>{model.field}
    {selected && !ready && status !== 'loading' &&
      <small role="alert">小九项目暂不可用。请刷新教学连接或手动更换服务，未自动切换。</small>}
    <details className="teaching-connection" data-selected={selected}>
    <summary>小九教学连接 <span role="status">{selected && ready ? '已连接 · 使用 StudyAgent 项目'
      : status === 'unpaired' ? '未配对 · 查看配对步骤' : states[status]}</span></summary>
    <div>
      <p>{teachingDisclosure[scope]}</p>
      <p>对话保留在小九的 StudyAgent 项目中，可能使用本机工具。每次提交前请确认。</p>
      {ready && !selected && <button type="button" onClick={() => setModelId(teachingProject)}>使用小九项目</button>}
      {live?.code && (status === 'unpaired' || status === 'disabled') && <>
        <p>在服务电脑的 StudyAgent 目录执行以下命令，仅为本人配对。它会替换原教学配对，独立助教不受影响。</p>
        <PairCommand code={live.code}/>
        <p>执行后刷新教学连接。首次配对默认使用小九项目，可在“小九项目模型”选择型号。</p>
      </>}
      {status !== 'insecure' && <button type="button" disabled={refreshing} onClick={() => void read(true)}
        title="同时重新读取平台模型目录">刷新教学连接</button>}
      {live?.code && !['unpaired','disabled'].includes(status) && <p>仅停用教学连接可在服务电脑执行 <code>npm run ai:bind -- teaching-off</code></p>}
    </div>
  </details></>;
  return { panel, catalog, modelId: selected ? teachingProject : platform.modelId, setModelId, authorize, selected,
    desktopModelId: model.desktopModelId, restoreProjectModel, verifyProjectModel, ready,
    canSend: selected ? ready && model.valid : (!owner || status !== 'loading') && modelInDirectory(platform.catalog, platform.modelId) };
}

function PairCommand({ code }: { code: string }) {
  const command = 'npm run ai:bind -- ' + code + ' --portal-teaching';
  const [result, setResult] = React.useState('');
  return <div><code>{command}</code>{' '}
    <button type="button" onClick={async () => {
      try { await navigator.clipboard.writeText(command); setResult('已复制'); }
      catch { setResult('请手动复制上方命令'); }
    }}>{result || '复制配对命令'}</button>
  </div>;
}
