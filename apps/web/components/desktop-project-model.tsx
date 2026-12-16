'use client';

import * as React from 'react';
import type { XiaojiuModelCatalog } from '@study-agent/contracts';
import './desktop-project-model.css';

export type ProjectCatalog = {
  at: number;
  models: Array<{ id: string; label: string; available: boolean }>;
};

type Scope = 'teaching' | 'assistant';
const key = (owner: string, scope: Scope) => 'study-agent.desktop-model.' + scope + '.' + encodeURIComponent(owner);

function saved(owner: string, scope: Scope) {
  try {
    const value = localStorage.getItem(key(owner, scope));
    if (value !== null) return value.length <= 180 ? value : '';
    if (scope === 'teaching') {
      const previous = localStorage.getItem('study-agent.xiaojiu-model.' + encodeURIComponent(owner));
      if (previous && previous !== 'auto' && previous.length <= 180) return previous;
    }
  } catch { /* The current page still works without browser storage. */ }
  return '';
}

export function useProjectModel(owner: string | null, enabled: boolean, live?: ProjectCatalog | null,
  fallback?: XiaojiuModelCatalog | null, scope: Scope = 'teaching', checking = false) {
  const [choice, setChoice] = React.useState({ owner: '', id: '' });
  const initial = React.useMemo(() => owner ? saved(owner, scope) : '', [owner, scope]);
  const storedProject = React.useMemo(() => {
    try { return !!owner && localStorage.getItem(key(owner, scope)) !== null; } catch { return false; }
  }, [owner, scope]);
  const inherited = storedProject || live?.models.some(item => item.id === initial && item.available) ? initial : '';
  const id = enabled && owner ? choice.owner === owner ? choice.id : inherited : '';
  React.useEffect(() => {
    if (!enabled || !owner || choice.owner === owner || !live) return;
    setChoice({ owner, id: inherited });
    try { localStorage.setItem(key(owner, scope), inherited); } catch { /* Optional. */ }
  }, [choice.owner, enabled, inherited, live, owner, scope]);
  function restore(value: string) {
    if (!owner) return;
    setChoice({ owner, id: value });
    try { localStorage.setItem(key(owner, scope), value); }
    catch { /* Keep the current choice in memory. */ }
  }
  const options = live?.models ?? (fallback?.models ?? [])
    .filter(model => !['personal', 'api'].includes(model.providerKey) && model.id !== 'auto')
    .map(model => ({ id: model.id, label: model.label, available: false }));
  const valid = !checking && (!id || Boolean(live?.models.some(model => model.id === id && model.available)));
  const field = enabled && owner ? <label className="sa-project-model">
    <span>小九项目模型</span>
    {checking ? <select value={id} disabled aria-busy="true">
      <option value={id}>正在核对项目型号…</option>
    </select> : <select value={id} onChange={event => restore(event.target.value)}>
      <option value="">跟随小九桌面</option>
      {id && !options.some(model => model.id === id) && <option value={id} disabled>{id} · {live ? '已下架' : '待核对'}</option>}
      {options.map(model => <option key={model.id} value={model.id} disabled={!model.available}>
        {model.label}{model.available ? '' : live ? ' · 暂不可用' : ' · 缓存'}
      </option>)}
    </select>}
    {!live && !checking && <small role="status">目录暂时不可用，刷新连接后可指定型号。</small>}
    {live && !valid && <small role="alert">已选型号不可用，请重新选择。</small>}
  </label> : null;
  return { field, valid, desktopModelId: id || undefined, restore };
}
