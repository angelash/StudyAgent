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
  const [selection, setSelection] = React.useState('');
  const [revision, setRevision] = React.useState(0);
  const { reload } = platform;
  React.useEffect(() => { setSelection(''); }, [owner, scope]);
  React.useEffect(() => {
    if (!owner) { setReceipt(undefined); return; }
    if (!teachingTransport(window.location.href, apiBaseUrl)) { setReceipt({ owner, status: 'insecure' }); return; }
    const controller = new AbortController(), signal = controller.signal;
    setReceipt({ owner, status: 'loading' });
    const check = taskRequest<{ teachingPortalProject: Status; pairCode: string; desktopCatalog?: ProjectCatalog | null }>('/ai/assistant/connections', {
      signal, cache: 'no-store', headers: { 'X-Study-Actor': owner },
    }).catch(() => null);
    void Promise.all([check, revision ? reload() : undefined]).then(([data]) => {
      if (signal.aborted) return;
      if (!data) { setReceipt({ owner, status: 'unavailable' }); return; }
      const status = Object.hasOwn(states, data.teachingPortalProject) ? data.teachingPortalProject : 'unavailable';
      const code = /^[a-f0-9]{32}$/.test(data.pairCode) ? data.pairCode : undefined;
      setReceipt({ owner, status, code, desktopCatalog: data.desktopCatalog });
    });
    return () => controller.abort();
  }, [owner, revision, reload]);

  const live = owner && receipt?.owner === owner ? receipt : undefined;
  const status = live?.status ?? 'loading', ready = status === 'ready';
  const selected = Boolean(owner && selection === owner);
  const model = useProjectModel(owner, selected, live?.desktopCatalog, platform.catalog);
  // Never mutate the platform catalog, its Auto default or the account's saved preference.
  const catalog = ready ? { ...(platform.catalog ?? { defaultModel: '' }), models: [option, ...(platform.catalog?.models ?? [])] } : platform.catalog;
  function setModelId(id: string) {
    if (id === teachingProject) { if (owner) setSelection(owner); return; }
    setSelection(''); platform.setModelId(id);
  }
  function authorize(text: string, action: string) {
    if (!ready || !owner || !teachingTransport(window.location.href, apiBaseUrl))
      throw Error('请在“小九教学连接”中核对授权并刷新状态，再发送到小九。');
    return teachingConsent(scope, owner, text, action, prompt => window.confirm(prompt));
  }
  const panel = !owner ? null : <>{model.field}<details className="teaching-connection" data-selected={selected}>
    <summary>小九教学连接 <span role="status">{selected && ready ? '本页已选用' : states[status]}</span></summary>
    <div>
      <p>{teachingDisclosure[scope]}</p>
      <p>选用项目连接后可指定小九模型。对话保留在 StudyAgent 项目，可能使用本机工具。每次提交前会请你确认。</p>
      {live?.code && (status === 'unpaired' || status === 'disabled') && <>
        <p>在运行 StudyAgent 服务的电脑上用同一系统账号执行下方命令。它会替换原教学配对，独立助教授权保持不变。</p>
        <code>npm run ai:bind -- {live.code} --portal-teaching</code>
        <p>完成后刷新状态，在模型列表中选择「{teachingProjectName}」。</p>
      </>}
      {status !== 'insecure' && <button type="button" disabled={status === 'loading'} onClick={() => setRevision(v => v + 1)}
        title="同时重新读取平台模型目录">刷新教学连接</button>}
      {live?.code && !['unpaired','disabled'].includes(status) && <p>仅停用教学连接可在服务电脑执行 <code>npm run ai:bind -- teaching-off</code></p>}
    </div>
  </details></>;
  return { panel, catalog, modelId: selected ? teachingProject : platform.modelId, setModelId, authorize, selected,
    desktopModelId: model.desktopModelId, canSend: selected ? ready && model.valid : modelInDirectory(platform.catalog, platform.modelId) };
}
