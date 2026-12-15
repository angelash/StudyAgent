'use client';

import * as React from 'react';
import type { XiaojiuModelCatalog } from '@study-agent/contracts';
import './desktop-project-model.css';

export type ProjectCatalog = {
  at: number;
  models: Array<{ id: string; label: string; available: boolean }>;
};

export function useProjectModel(owner: string | null, enabled: boolean, live?: ProjectCatalog | null,
  fallback?: XiaojiuModelCatalog | null) {
  const [choice, setChoice] = React.useState({ owner: '', id: '' });
  const id = enabled && owner && choice.owner === owner ? choice.id : '';
  const options = live?.models ?? (fallback?.models ?? [])
    .filter(model => !['personal', 'api'].includes(model.providerKey) && model.id !== 'auto')
    .map(model => ({ id: model.id, label: model.label, available: false }));
  const valid = !id || Boolean(live?.models.some(model => model.id === id && model.available));
  const field = enabled && owner ? <label className="sa-project-model">
    <span>小九项目模型</span>
    <select value={id} onChange={event => setChoice({ owner, id: event.target.value })}>
      <option value="">跟随小九桌面</option>
      {id && !options.some(model => model.id === id) && <option value={id} disabled>{id} · 已下架</option>}
      {options.map(model => <option key={model.id} value={model.id} disabled={!model.available}>
        {model.label}{model.available ? '' : live ? ' · 暂不可用' : ' · 缓存'}
      </option>)}
    </select>
    {!live && <small role="status">目录暂时不可用，刷新连接后可指定型号。</small>}
    {live && !valid && <small role="alert">已选型号不可用，请重新选择。</small>}
  </label> : null;
  return { field, valid, desktopModelId: id || undefined };
}
