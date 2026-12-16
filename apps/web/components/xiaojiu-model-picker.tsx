'use client';
import * as React from 'react';
import type { XiaojiuModelCatalog, XiaojiuModelOption, XiaojiuTextCheck } from '@study-agent/contracts';
import { useSessionUser } from '../lib/session-user';
import { sharedRequest } from '../lib/shared-resource';
import { taskRequest } from '../lib/model-task-feedback';
import { teachingProject } from '../lib/teaching-project';
import './xiaojiu-model-picker.css';

type ModelStatus = {
  gateway: 'disabled' | 'unknown' | 'blocked' | 'rate-limited' | 'unavailable' | 'ready';
  checkedAt: string | null;
  blockedModels: string[];
  apiConfigured: boolean;
};
type Directory = { owner: string; catalog: XiaojiuModelCatalog | null; modelId: string; error: string; refreshing: boolean };
type PickerCatalog = XiaojiuModelCatalog & { availability?: ModelStatus | null; refreshing?: boolean };

export const xiaojiuModelStorageKey = (ownerId: string) => 'study-agent.xiaojiu-model.' + encodeURIComponent(ownerId);

function savedChoice(owner: string, catalog: XiaojiuModelCatalog) {
  let saved = '';
  try { saved = window.localStorage.getItem(xiaojiuModelStorageKey(owner)) ?? ''; }
  catch { /* Preferences are optional. The legacy shared key has no verified owner. */ }
  // A vanished explicit choice needs another explicit choice, including after reloading the page.
  if (saved && saved.length <= 180 && saved !== teachingProject && !saved.startsWith('personal-')) return saved;
  return catalog.defaultModel;
}

export function modelInDirectory(catalog: PickerCatalog | null, value: string) {
  const model = catalog?.models.find(item => item.id === (value === 'auto' ? catalog.defaultModel : value));
  if (!model) return false;
  const status = catalog?.availability;
  if (!status || model.providerKey === 'personal') return true;
  if (model.providerKey === 'api') return status.apiConfigured;
  return status.gateway !== 'blocked' && status.gateway !== 'rate-limited' && !status.blockedModels?.includes(model.id);
}

export async function verifyPlatformModel(owner: string, modelId: string) {
  const options = { headers: { 'X-Study-Actor': owner }, cache: 'no-store' as const };
  const [catalog, availability] = await Promise.all([
    taskRequest<XiaojiuModelCatalog>('/ai/models', options),
    taskRequest<ModelStatus>('/ai/model-status', options),
  ]);
  if (!modelInDirectory({ ...catalog, availability }, modelId)) {
    const model = catalog.models.find(item => item.id === (modelId === 'auto' ? catalog.defaultModel : modelId));
    throw Error(describeService(model, availability).label + ' 请核对服务和型号后再发送。');
  }
}

export function useXiaojiuModels(enabled = true) {
  const identity = useSessionUser();
  const owner = enabled && identity?.id;
  const [directory, setDirectory] = React.useState<Directory>();
  const [status, setStatus] = React.useState<{ owner: string; value: ModelStatus | null }>();
  const manual = React.useRef<() => Promise<void>>(async () => {});
  const reload = React.useCallback(() => manual.current(), []);
  const lastOwner = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!owner) { setDirectory(undefined); setStatus(undefined); return; }
    const controller = new AbortController();
    const options = { signal: controller.signal, scope: { actorId: owner } };
    // Reopening or manually refreshing requests a new receipt, while concurrent mounts still share their reads.
    const fresh = lastOwner.current === owner;
    lastOwner.current = owner;
    const empty: Directory = { owner, catalog: null, modelId: 'auto', error: '', refreshing: true };
    // Status is a cheap observation of recent calls. It neither probes a provider nor gates the independent catalog.
    let sequence = 0, directorySequence = 0;
    function readStatus(maxAgeMs: number, refresh = false) {
      const request = ++sequence;
      return sharedRequest<ModelStatus>('/ai/model-status', { ...options, maxAgeMs, refresh }).catch(() => null).then(value => {
        if (!controller.signal.aborted && request === sequence) setStatus({ owner: options.scope.actorId, value });
      });
    }
    async function readDirectory(refresh: boolean) {
      const request = ++directorySequence, owner = options.scope.actorId;
      const active = () => !controller.signal.aborted && request === directorySequence;
      setDirectory(old => old?.owner === owner ? { ...old, error: '', refreshing: true } : empty);
      const list = sharedRequest<XiaojiuModelCatalog>('/ai/models', { ...options, maxAgeMs: fresh ? 0 : 5000, refresh }).then(catalog => {
        if (!active()) return;
        const initial = savedChoice(owner, catalog);
        setDirectory(old => ({ owner, catalog, refreshing: true, error: '', modelId: old?.owner === owner && old.catalog ? old.modelId : initial }));
      }).catch(error => {
        if (active()) setDirectory(old => ({ ...(old?.owner === owner ? old : empty), error: (error as Error).message }));
      });
      await Promise.all([list, readStatus(fresh ? 0 : 3000, refresh)]);
      if (active()) setDirectory(old => old?.owner === owner ? { ...old, refreshing: false } : old);
    }
    manual.current = () => readDirectory(true);
    void readDirectory(false);
    let lastRefresh = Date.now();
    function refreshIfVisible(force = false) {
      if (document.visibilityState === 'hidden') return;
      if (force || Date.now() - lastRefresh >= 60_000) {
        lastRefresh = Date.now();
        void readDirectory(true);
      } else void readStatus(3000);
    }
    const focus = () => refreshIfVisible();
    const online = () => refreshIfVisible(true);
    const interval = window.setInterval(focus, 90_000);
    document.addEventListener('visibilitychange', focus);
    window.addEventListener('focus', focus);
    window.addEventListener('online', online);
    return () => {
      controller.abort();
      manual.current = async () => {};
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', focus);
      window.removeEventListener('focus', focus);
      window.removeEventListener('online', online);
    };
  }, [owner]);
  const current = owner && directory?.owner === owner ? directory : undefined;
  const availability = owner && status?.owner === owner ? status.value : undefined;
  const catalog = React.useMemo<PickerCatalog | null>(() => current?.catalog ? { ...current.catalog, availability, refreshing: current.refreshing } : null,
    [current?.catalog, current?.refreshing, availability]);
  function setModelId(value: string) {
    if (!owner || value === teachingProject || value.startsWith('personal-')) return;
    setDirectory(old => old?.owner === owner ? { ...old, modelId: value } : old);
    try { window.localStorage.setItem(xiaojiuModelStorageKey(owner), value); }
    catch { /* Local preference is optional. */ }
  }
  const modelId = current?.modelId ?? 'auto';
  return { catalog, modelId, setModelId, error: current?.error ?? '', reload, available: modelInDirectory(catalog, modelId) };
}

const timeFormat = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
function displayTime(iso: string | null) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '';
  return timeFormat.format(new Date(iso));
}

function catalogInfo(catalog: PickerCatalog) {
  if (catalog.refreshing) return '正在读取模型目录…';
  const source = catalog.catalogSource;
  if (!source) return '';
  const stale = catalog.catalogStale;
  if (source === 'builtin') return stale ? '目录读取失败，使用内置小九列表' : '内置小九列表';
  if (source === 'api-only') return stale ? '小九目录读取失败，仅显示平台 API' : '仅平台 API · 独立配置';
  const name = source === 'xiaojiu-cache' ? '小九本机缓存' : '小九配置文件';
  const count = catalog.models.filter(m => m.providerKey !== 'api' && m.providerKey !== 'personal').length;
  const at = displayTime(catalog.catalogSyncedAt ?? null);
  return (stale ? '读取失败，沿用上次目录 · ' : '') + name + ' · ' + count + ' 个模型' + (at ? ' · ' + at + ' 读取' : '');
}

function checkLabel(check: XiaojiuTextCheck | undefined) {
  if (!check || check.status === 'unknown' || !check.checkedAt || !Number.isFinite(Date.parse(check.checkedAt))) return '尚未进行文字检查';
  const historical = check.historical || Boolean(check.expiresAt && Date.parse(check.expiresAt) <= Date.now());
  const state = check.status === 'passed' ? '文字检查通过' : '文字检查未通过';
  return `${historical ? '历史' : '上次'}${state} · ${displayTime(check.checkedAt)}`;
}

function checkNote(check: XiaojiuTextCheck | undefined) {
  if (check?.status === 'failed') return '未取得可核对的完整回答，可重试或换型。';
  if (check?.reason === 'catalog-changed') return '目录已更新，需重新检查文字回复。';
  if (check?.reason === 'connection-changed') return '连接已变化，需重新检查文字回复。';
  if (check?.reason === 'report-invalid' || check?.reason === 'report-unavailable') return '检查记录暂时无法核对。';
  return '';
}

type Availability = { tone: 'info' | 'danger' | 'warning' | 'success'; label: string; short?: string; note?: string };

function describeService(model: XiaojiuModelOption | undefined, status: PickerCatalog['availability']): Availability {
  if (!model) return { tone: 'warning', label: '原模型不在当前目录，请重新选择。' };
  if (model.id === teachingProject) return { tone: 'info', label: '在小九项目模型中选择型号', note: '每次发送前确认教学授权。' };
  if (model.providerKey === 'personal') return { tone: 'info', label: '个人连接 · 仅用于本人独立助教' };
  if (status === undefined) return { tone: 'info', label: '正在读取服务状态…' };
  if (!status) return { tone: 'warning', label: '暂时无法读取服务状态。' };
  if (model.providerKey === 'api') return status.apiConfigured
    ? { tone: 'info', label: '平台 API 已配置', note: '独立配置，实际调用结果以服务响应为准。' }
    : { tone: 'danger', label: '平台 API 未配置', short: '未配置' };
  if (status.gateway === 'disabled') return { tone: 'warning', label: '小九网关已关闭', short: '已关闭' };
  if (status.gateway === 'blocked') return { tone: 'danger', label: '小九网关授权受阻', short: '授权受阻',
    note: '网关暂不能发送。项目连接单独授权，配对后可使用小九工作台。' };
  if (status.blockedModels?.includes(model.id)) return { tone: 'danger', label: '当前模型未获授权', short: '未授权', note: '请改选其他模型。' };
  if (status.gateway === 'rate-limited') return { tone: 'warning', label: '小九网关已限流，请稍后再试。', short: '限流中' };
  if (status.gateway === 'unavailable') return { tone: 'warning', label: '小九网关暂时不可用', short: '暂不可用' };
  const at = displayTime(status.checkedAt);
  if (status.gateway === 'ready' && at)
    return { tone: 'success', label: '小九网关最近收到有效文字回复 · ' + at, note: '单个模型的可用性需分别核对。' };
  return { tone: 'info', label: '暂无近期网关响应记录' };
}

export function XiaojiuModelPicker(input: {
  catalog: PickerCatalog | null;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  compact?: boolean;
  presentation?: 'panel' | 'inline';
  error?: string;
  onRetry?: () => void;
}) {
  const noticeId = React.useId();
  const models = input.catalog?.models ?? [];
  const defaultModel = models.find(model => model.id === input.catalog?.defaultModel);
  const selected = input.value === 'auto' ? defaultModel : models.find(model => model.id === input.value);
  const groups = new Map<string, XiaojiuModelOption[]>();
  for (const model of models) {
    if (model.primary || model.providerKey === 'personal') continue;
    const provider = model.provider?.trim() || '其他';
    const rows = groups.get(provider) ?? [];
    rows.push(model);
    groups.set(provider, rows);
  }
  const personal = models.filter(model => model.providerKey === 'personal' && model.id !== teachingProject);
  const teaching = models.find(model => model.id === teachingProject);
  const live = input.catalog?.availability;
  const source = selected?.providerKey === 'api' && input.catalog?.catalogSource !== 'api-only'
    ? '平台 API · 独立配置'
    : input.catalog && selected?.providerKey !== 'personal' ? catalogInfo(input.catalog) : '';
  const connection = selected?.providerKey === 'personal' || selected?.providerKey === 'api';
  const state = describeService(selected, live);
  const check = selected?.textCheck;
  const note = checkNote(check);
  const failed = state.tone === 'danger' || state.tone === 'warning' || (!connection && (check?.status === 'failed' || input.catalog?.catalogStale));
  const inline = input.presentation === 'inline';
  const warning = state.tone === 'danger' || state.tone === 'warning' ? state.label
    : !connection && input.catalog?.catalogStale ? '目录未更新，请刷新。' : '';
  const notice = !input.error && input.catalog && !inline ? warning : '';
  function label(model: XiaojiuModelOption) {
    const short = describeService(model, live).short;
    return model.label + (short ? ' · ' + short : '') + (model.textCheck?.status === 'failed' ? ' · 上次未通过' : '');
  }
  const qualification = <div className="xiaojiu-model-check" data-status={failed ? 'failed' : check?.status ?? 'unknown'}>
    {!input.compact && selected?.providerKey !== 'api' && selected?.description && <small>{selected.description}</small>}
    {source && <small className="xiaojiu-catalog-source" role="status" data-stale={input.catalog?.catalogStale}>{source}</small>}
    <div className="xiaojiu-service-state" data-tone={state.tone}>
      {notice !== state.label && <span role="status">{state.label}</span>}
      {!input.error && selected?.providerKey !== 'personal' && input.onRetry &&
        <button type="button" disabled={input.catalog?.refreshing} onClick={input.onRetry} title="重新读取模型目录与服务状态">刷新服务状态</button>}
    </div>
    {state.note && <small>{state.note}</small>}
    {!connection && selected && <>
      {(!note || check?.status !== 'unknown') && <span>{checkLabel(check)}</span>}
      {note && <small>{note}</small>}
    </>}
  </div>;
  return <div className="xiaojiu-model-picker" data-compact={input.compact} data-presentation={input.presentation??'panel'}>
    <label><span>{teaching || personal.length ? '模型服务' : '模型'}</span><select aria-label="选择大模型" value={input.value} aria-describedby={notice || input.error ? noticeId : undefined}
      disabled={input.disabled || !input.catalog} onChange={event => input.onChange(event.target.value)}>
      {teaching && <optgroup label="小九 AI · 项目对话"><option value={teaching.id}>{label(teaching)}</option></optgroup>}
      {personal.length > 0 && <optgroup label="个人连接">{personal.map(model =>
        <option key={model.id} value={model.id}>{label(model)}</option>)}</optgroup>}
      {input.catalog && input.value && input.value !== 'auto' && !selected && <option value={input.value} disabled>
        {input.value === teachingProject ? '小九教学连接 · 请刷新授权' : '原模型已不在目录'}
      </option>}
      <option value="auto" disabled={!defaultModel}>Auto · {defaultModel ? '平台默认 ' + label(defaultModel) : input.catalog ? '平台默认模型不在目录' : '平台默认模型'}</option>
      <optgroup label="平台网关 · 常用模型">{input.catalog?.models.filter(model => model.primary).map(model =>
        <option key={model.id} value={model.id}>{label(model)}{model.default ? ' · 默认' : ''}</option>)}</optgroup>
      {[...groups].map(([provider, rows]) => <optgroup key={provider} label={provider}>{rows.map(model =>
        <option key={model.id} value={model.id}>{label(model)}</option>)}</optgroup>)}
    </select></label>
    {input.catalog && <details className="xiaojiu-model-check-popover" data-status={failed ? 'failed' : check?.status ?? 'unknown'}
      onKeyDown={event => {
        if (event.key !== 'Escape' || !event.currentTarget.open) return;
        event.stopPropagation(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus();
      }}>
      <summary aria-label={connection ? '模型连接说明' : '模型文字检查说明'} title="模型详情与服务状态">{failed ? '!' : 'ⓘ'}</summary>
      {qualification}
    </details>}
    {notice && <small className="xiaojiu-model-warning" id={noticeId} role="status">{notice}</small>}
    {input.error && <div className="xiaojiu-model-reload" id={noticeId} role="alert"><span>模型目录暂未读取成功。</span>
      {input.onRetry && <button type="button" onClick={input.onRetry}>重新读取模型目录</button>}</div>}
    {!input.compact && selected?.providerKey === 'api' && <small>发送后将使用平台 API 配额。</small>}
  </div>;
}
