'use client';
import * as React from 'react';
import type { XiaojiuModelCatalog, XiaojiuModelOption, XiaojiuTextCheck } from '@study-agent/contracts';
import { useSessionUser } from '../lib/session-user';
import { sharedRequest } from '../lib/shared-resource';
import { teachingProject } from '../lib/teaching-project';
import './xiaojiu-model-picker.css';

type ModelStatus = {
  gateway: 'disabled' | 'unknown' | 'blocked' | 'rate-limited' | 'unavailable' | 'ready';
  checkedAt: string | null;
  blockedModels: string[];
  apiConfigured: boolean;
};
type Directory = { owner: string; catalog: XiaojiuModelCatalog | null; modelId: string; error: string };
type PickerCatalog = XiaojiuModelCatalog & { availability?: ModelStatus | null };

export const xiaojiuModelStorageKey = (ownerId: string) => 'study-agent.xiaojiu-model.' + encodeURIComponent(ownerId);

function savedChoice(owner: string, catalog: XiaojiuModelCatalog) {
  let saved = '';
  try { saved = window.localStorage.getItem(xiaojiuModelStorageKey(owner)) ?? ''; }
  catch { /* Preferences are optional. The legacy shared key has no verified owner. */ }
  if (saved === 'auto' || saved && saved !== teachingProject && !saved.startsWith('personal-') && catalog.models.some(model => model.id === saved)) return saved;
  return catalog.defaultModel;
}

export function useXiaojiuModels(enabled = true) {
  const identity = useSessionUser();
  const owner = enabled && identity?.id;
  const [directory, setDirectory] = React.useState<Directory>();
  const [status, setStatus] = React.useState<{ owner: string; value: ModelStatus | null }>();
  const [revision, setRevision] = React.useState(0);
  const lastOwner = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!owner) { setDirectory(undefined); setStatus(undefined); return; }
    const controller = new AbortController();
    const options = { signal: controller.signal, scope: { actorId: owner } };
    // Reopening or manually refreshing requests a new receipt, while concurrent mounts still share their reads.
    const fresh = lastOwner.current === owner;
    lastOwner.current = owner;
    const empty: Directory = { owner, catalog: null, modelId: 'auto', error: '' };
    setDirectory(old => old?.owner === owner ? { ...old, error: '' } : empty);
    sharedRequest<XiaojiuModelCatalog>('/ai/models', { ...options, maxAgeMs: fresh ? 0 : 5000 }).then(catalog => {
      if (controller.signal.aborted) return;
      const initial = savedChoice(owner, catalog);
      setDirectory(old => ({ owner, catalog, error: '', modelId: old?.owner === owner && old.catalog ? old.modelId : initial }));
    }).catch(error => {
      if (!controller.signal.aborted) setDirectory(old => ({ ...(old?.owner === owner ? old : empty), error: (error as Error).message }));
    });
    // Status is a cheap observation of recent calls. It neither probes a provider nor gates the independent catalog.
    let sequence = 0;
    function readStatus(maxAgeMs: number) {
      const request = ++sequence;
      sharedRequest<ModelStatus>('/ai/model-status', { ...options, maxAgeMs }).catch(() => null).then(value => {
        if (!controller.signal.aborted && request === sequence) setStatus({ owner: options.scope.actorId, value });
      });
    }
    readStatus(fresh ? 0 : 3000);
    const focus = () => readStatus(3000);
    const online = () => readStatus(0);
    window.addEventListener('focus', focus);
    window.addEventListener('online', online);
    return () => {
      controller.abort();
      window.removeEventListener('focus', focus);
      window.removeEventListener('online', online);
    };
  }, [owner, revision]);
  const current = owner && directory?.owner === owner ? directory : undefined;
  const availability = owner && status?.owner === owner ? status.value : undefined;
  const catalog = React.useMemo<PickerCatalog | null>(() => current?.catalog ? { ...current.catalog, availability } : null,
    [current?.catalog, availability]);
  function setModelId(value: string) {
    if (!owner || value === teachingProject || value.startsWith('personal-')) return;
    setDirectory(old => old?.owner === owner ? { ...old, modelId: value } : old);
    try { window.localStorage.setItem(xiaojiuModelStorageKey(owner), value); }
    catch { /* Local preference is optional. */ }
  }
  return { catalog, modelId: current?.modelId ?? 'auto', setModelId, error: current?.error ?? '', reload: () => setRevision(value => value + 1) };
}

const timeFormat = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
function displayTime(iso: string | null) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '';
  return timeFormat.format(new Date(iso));
}

function checkLabel(check: XiaojiuTextCheck | undefined) {
  if (!check || check.status === 'unknown' || !check.checkedAt || !Number.isFinite(Date.parse(check.checkedAt))) return '尚未进行文字检查';
  const historical = check.historical || Boolean(check.expiresAt && Date.parse(check.expiresAt) <= Date.now());
  const state = check.status === 'passed' ? '文字检查通过' : '文字检查未通过';
  return `${historical ? '历史' : '上次'}${state} · ${displayTime(check.checkedAt)}`;
}

function checkNote(check: XiaojiuTextCheck | undefined) {
  if (check?.status === 'failed') return '未取得可核对的完整回答，可重试或换型。';
  if (check?.reason === 'catalog-changed') return '模型目录已变化，原检查需要更新。';
  if (check?.reason === 'connection-changed') return '连接已变化，原检查需要更新。';
  if (check?.reason === 'report-invalid' || check?.reason === 'report-unavailable') return '检查记录暂时无法核对。';
  return check?.status === 'passed' ? '记录的是当时的完整文字回答。' : '';
}

type Availability = { tone: 'info' | 'danger' | 'warning' | 'success'; label: string; short?: string; note?: string };

function describeService(model: XiaojiuModelOption | undefined, status: PickerCatalog['availability']): Availability {
  if (!model) return { tone: 'warning', label: '原模型不在当前目录，请重新选择。' };
  if (model.id === teachingProject) return { tone: 'info', label: '教学连接 · 每次发往小九前确认' };
  if (model.providerKey === 'personal') return { tone: 'info', label: '个人连接 · 仅用于本人独立助教' };
  if (status === undefined) return { tone: 'info', label: '正在读取服务状态…' };
  if (!status) return { tone: 'warning', label: '暂时无法读取服务状态。' };
  if (model.providerKey === 'api') return status.apiConfigured
    ? { tone: 'info', label: '平台 API 已配置', note: '实际调用结果以服务响应为准。' }
    : { tone: 'danger', label: '平台 API 未配置', short: '未配置' };
  if (status.gateway === 'disabled') return { tone: 'warning', label: '小九网关已关闭', short: '已关闭' };
  if (status.gateway === 'blocked') return { tone: 'danger', label: '小九网关授权受阻', short: '授权受阻', note: '请联系管理员核对客户端授权。' };
  if (status.blockedModels?.includes(model.id)) return { tone: 'danger', label: '当前模型未获授权', short: '未授权', note: '请改选其他模型。' };
  if (status.gateway === 'rate-limited') return { tone: 'warning', label: '小九网关已限流，请稍后再试。', short: '限流中' };
  if (status.gateway === 'unavailable') return { tone: 'warning', label: '小九网关暂时不可用', short: '暂不可用' };
  const at = displayTime(status.checkedAt);
  if (status.gateway === 'ready' && at)
    return { tone: 'success', label: '小九网关最近收到有效文字回复 · ' + at, note: '单个模型的可用性需分别核对。' };
  return { tone: 'info', label: '小九网关状态未知' };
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
  const checkId = React.useId();
  const models = input.catalog?.models ?? [];
  const defaultModel = models.find(model => model.id === input.catalog?.defaultModel);
  const selected = input.value === 'auto' ? defaultModel : models.find(model => model.id === input.value);
  const groups = ['OpenAI', 'xAI', '智谱', 'DeepSeek', 'Anthropic', '小米', '通义千问', '模型 API'] as const;
  const personal = models.filter(model => model.providerKey === 'personal' && model.id !== teachingProject);
  const teaching = models.find(model => model.id === teachingProject);
  const live = input.catalog?.availability;
  const connection = selected?.providerKey === 'personal' || selected?.providerKey === 'api';
  const state = describeService(selected, live);
  const check = selected?.textCheck;
  const failed = state.tone === 'danger' || state.tone === 'warning' || (!connection && check?.status === 'failed');
  function label(model: XiaojiuModelOption) {
    const short = describeService(model, live).short;
    return model.label + (short ? ' · ' + short : '') + (model.textCheck?.status === 'failed' ? ' · 上次未通过' : '');
  }
  const qualification = <div className="xiaojiu-model-check" id={checkId} data-status={failed ? 'failed' : check?.status ?? 'unknown'}>
    <div className="xiaojiu-service-state" data-tone={state.tone}>
      <span role="status">{state.label}</span>
      {selected?.providerKey !== 'personal' && input.onRetry && <button type="button" disabled={live === undefined} onClick={input.onRetry}>刷新服务状态</button>}
    </div>
    {state.note && <small>{state.note}</small>}
    {!connection && selected && <>
      <span>{checkLabel(check)}</span>
      {checkNote(check) && <small>{checkNote(check)}</small>}
    </>}
  </div>;
  return <div className="xiaojiu-model-picker" data-compact={input.compact} data-presentation={input.presentation??'panel'}>
    <label><span>模型</span><select aria-label="选择大模型" value={input.value} aria-describedby={input.catalog ? checkId : undefined}
      disabled={input.disabled || !input.catalog} onChange={event => input.onChange(event.target.value)}>
      {teaching && <optgroup label="教学连接"><option value={teaching.id}>{label(teaching)}</option></optgroup>}
      {personal.length > 0 && <optgroup label="个人连接">{personal.map(model =>
        <option key={model.id} value={model.id}>{label(model)}</option>)}</optgroup>}
      {input.catalog && input.value && input.value !== 'auto' && !selected && <option value={input.value} disabled>
        {input.value === teachingProject ? '小九教学连接 · 请刷新授权' : '原模型已不在目录'}
      </option>}
      <option value="auto" disabled={!defaultModel}>Auto · {defaultModel ? '平台默认 ' + label(defaultModel) : '平台默认模型'}</option>
      <optgroup label="常用模型">{input.catalog?.models.filter(model => model.primary).map(model =>
        <option key={model.id} value={model.id}>{label(model)}{model.default ? ' · 默认' : ''}</option>)}</optgroup>
      {groups.map(provider => {
        const rows = input.catalog?.models.filter(model => !model.primary && model.provider === provider) ?? [];
        return rows.length ? <optgroup key={provider} label={provider}>{rows.map(model =>
          <option key={model.id} value={model.id}>{label(model)}</option>)}</optgroup> : null;
      })}
    </select></label>
    {input.catalog && (input.presentation === 'inline' ? <details className="xiaojiu-model-check-popover" data-status={failed ? 'failed' : check?.status ?? 'unknown'}
      onKeyDown={event => {
        if (event.key !== 'Escape' || !event.currentTarget.open) return;
        event.stopPropagation(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus();
      }}>
      <summary aria-label={connection ? '模型连接说明' : '模型文字检查说明'} title={state.label} aria-describedby={checkId}>{failed ? '!' : 'ⓘ'}</summary>
      {qualification}
    </details> : qualification)}
    {input.error && <div className="xiaojiu-model-reload" role="alert"><span>模型目录暂未读取成功。</span>
      {input.onRetry && <button type="button" onClick={input.onRetry}>重新读取模型目录</button>}</div>}
    {!input.compact && <p><b>{selected?.label ?? (input.catalog ? '请重新选择模型' : '正在读取模型目录')}</b>
      <span>{input.value === 'auto' ? '使用平台默认模型 ' + (defaultModel?.id ?? '') : selected?.description}</span></p>}
  </div>;
}
