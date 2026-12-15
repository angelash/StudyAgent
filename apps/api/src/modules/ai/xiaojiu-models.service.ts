import { BadRequestException, Injectable } from '@nestjs/common';
import { loadApiEnv } from '@study-agent/config';
import type { XiaojiuModelCatalog, XiaojiuModelOption } from '@study-agent/contracts';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { directApiSettings } from './direct-api';
import { bindingStamp, XiaojiuCatalogReader } from './xiaojiu-catalog';

type ModelSeed = Omit<XiaojiuModelOption, 'primary' | 'default'> & { primary?: boolean };

const primaryOrder = [
  'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-luna', 'grok-4.7', 'glm-5.3-flash',
  'deepseek-v4-flash', 'claude-opus-5.5', 'claude-sonnet-5',
];

const fallbackModels: ModelSeed[] = [
  { id: 'gpt-6-astra', label: 'GPT-6 Astra', catalogLabel: 'GPT-6-Astra', description: '复杂任务与高质量推理', provider: 'OpenAI', providerKey: 'openai', inputModalities: ['text', 'image'] },
  { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', catalogLabel: 'GPT-6.1-Sol', description: '日常学习与通用工作模型', provider: 'OpenAI', providerKey: 'openai', inputModalities: ['text', 'image'] },
  { id: 'gpt-6-sol', label: 'GPT-6 Sol', catalogLabel: 'GPT-6-Sol', description: '上一代通用工作模型', provider: 'OpenAI', providerKey: 'openai', inputModalities: ['text'] },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna', catalogLabel: 'GPT-6-Luna', description: '轻量快速模型', provider: 'OpenAI', providerKey: 'openai', inputModalities: ['text'] },
  { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol', catalogLabel: 'GPT-5.6-Sol', description: '稳定通用模型', provider: 'OpenAI', providerKey: 'openai', inputModalities: ['text'] },
  { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra', catalogLabel: 'GPT-5.6-Terra', description: '平衡型模型', provider: 'OpenAI', providerKey: 'openai', inputModalities: ['text'] },
  { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna', catalogLabel: 'GPT-5.6-Luna', description: '快速高效模型', provider: 'OpenAI', providerKey: 'openai', inputModalities: ['text'] },
  { id: 'gpt-5.5', label: 'GPT-5.5', catalogLabel: 'GPT-5.5', description: '兼容旧对话的通用模型', provider: 'OpenAI', providerKey: 'openai', inputModalities: ['text'] },
  { id: 'glm-5.2', label: 'GLM-5.2', catalogLabel: 'GLM-5.2', description: '智谱通用模型', provider: '智谱', providerKey: 'zhipu', inputModalities: ['text'] },
  { id: 'glm-5.3-flash', label: 'GLM-5.3 Flash', catalogLabel: 'GLM-5.3 Flash', description: '智谱快速模型', provider: '智谱', providerKey: 'zhipu', inputModalities: ['text', 'image'] },
  { id: 'glm-5.3', label: 'GLM-5.3', catalogLabel: 'GLM-5.3', description: '智谱旗舰模型', provider: '智谱', providerKey: 'zhipu', inputModalities: ['text'] },
  { id: 'grok-4.6', label: 'Grok-4.6', catalogLabel: 'Grok-4.6', description: 'xAI 通用模型', provider: 'xAI', providerKey: 'xai', inputModalities: ['text', 'image'] },
  { id: 'grok-4.7', label: 'Grok-4.7', catalogLabel: 'Grok-4.7', description: 'xAI 最新通用模型', provider: 'xAI', providerKey: 'xai', inputModalities: ['text', 'image'] },
  { id: 'deepseek-v4-flash', label: 'DeepSeek V4.1 Flash', catalogLabel: 'DeepSeek V4 Flash', description: '当前渠道：DeepSeek V4 Flash · 快速推理与文档复核', provider: 'DeepSeek', providerKey: 'deepseek', inputModalities: ['text', 'image'] },
  { id: 'claude-opus-5', label: 'Claude Opus 5', catalogLabel: 'Claude Opus 5', description: 'Anthropic 旗舰模型', provider: 'Anthropic', providerKey: 'anthropic', inputModalities: ['text', 'image'] },
  { id: 'claude-opus-5.5', label: 'Claude Opus 5.5', catalogLabel: 'Claude Opus 5.5', description: 'Anthropic 复杂任务模型', provider: 'Anthropic', providerKey: 'anthropic', inputModalities: ['text', 'image'] },
  { id: 'claude-sonnet-5', label: 'Claude Sonnet 5', catalogLabel: 'Claude Sonnet 5', description: 'Anthropic 平衡型模型', provider: 'Anthropic', providerKey: 'anthropic', inputModalities: ['text', 'image'] },
  { id: 'claude-fable-5-1', label: 'Claude Fable 5.1', catalogLabel: 'Claude Fable 5.1', description: 'Anthropic 创作与表达模型', provider: 'Anthropic', providerKey: 'anthropic', inputModalities: ['text', 'image'] },
  { id: 'mimo-v2.6-pro', label: 'MiMo V2.6 Pro', catalogLabel: 'MiMo V2.6 Pro', description: '小米通用模型', provider: '小米', providerKey: 'xiaomi', inputModalities: ['text'] },
  { id: 'mimo-v2.6-flash', label: 'MiMo V2.6 Flash', catalogLabel: 'MiMo V2.6 Flash', description: '小米快速模型', provider: '小米', providerKey: 'xiaomi', inputModalities: ['text'] },
  { id: 'mimo-v2.6-pro-ultraspeed', label: 'MiMo V2.6 Pro Ultraspeed', catalogLabel: 'MiMo V2.6 Pro Ultraspeed', description: '小米高速模型', provider: '小米', providerKey: 'xiaomi', inputModalities: ['text'] },
  { id: 'qwen3.8-max', label: 'Qwen3.8 Max', catalogLabel: 'Qwen3.8 Max', description: '通义千问旗舰模型', provider: '通义千问', providerKey: 'qwen', inputModalities: ['text'] },
];

function providerFor(slug: string): Pick<XiaojiuModelOption, 'provider' | 'providerKey'> {
  if (slug.startsWith('gpt-')) return { provider: 'OpenAI', providerKey: 'openai' };
  if (slug.startsWith('grok-')) return { provider: 'xAI', providerKey: 'xai' };
  if (slug.startsWith('glm-')) return { provider: '智谱', providerKey: 'zhipu' };
  if (slug.startsWith('deepseek-')) return { provider: 'DeepSeek', providerKey: 'deepseek' };
  if (slug.startsWith('claude-')) return { provider: 'Anthropic', providerKey: 'anthropic' };
  if (slug.startsWith('mimo-')) return { provider: '小米', providerKey: 'xiaomi' };
  if (slug.startsWith('qwen')) return { provider: '通义千问', providerKey: 'qwen' };
  return { provider: '其他', providerKey: 'other' };
}

export function codexHomeDirectory() {
  return process.env.CODEX_HOME ?? resolve(homedir(), '.codex');
}

export function compatibleCodexCatalog(sourcePath: string) {
  const catalog = JSON.parse(readFileSync(sourcePath, 'utf8')) as Record<string, unknown>;
  const models = Array.isArray(catalog.models) ? catalog.models : [];
  for (const value of models) {
    if (!value || typeof value !== 'object') continue;
    const model = value as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(model, 'supports_reasoning_summaries'))
      model.supports_reasoning_summaries = false;
    if (!Object.prototype.hasOwnProperty.call(model, 'supports_parallel_tool_calls'))
      model.supports_parallel_tool_calls = false;
  }
  return catalog;
}

@Injectable()
export class XiaojiuModelsService {
  private readonly env = loadApiEnv();

  private readonly reader = new XiaojiuCatalogReader();
  private lastBinding?: string;
  private poll?: NodeJS.Timeout;

  onApplicationBootstrap() {
    if (this.env.XIAOJIU_CHAT_ENABLED !== 'true') return;
    this.snapshot();
    this.poll = setInterval(() => {
      if (bindingStamp() !== this.lastBinding) this.snapshot();
    }, 2000);
    this.poll.unref();
  }

  onModuleDestroy() { clearInterval(this.poll); }

  private snapshot() {
    const binding = bindingStamp();
    const changed = binding !== this.lastBinding;
    this.lastBinding = binding;
    return this.reader.read(codexHomeDirectory(), this.env.XIAOJIU_CHAT_ENABLED === 'true', changed);
  }

  catalog(): XiaojiuModelCatalog {
    const current = this.snapshot();
    const defaultModel = this.env.XIAOJIU_CHAT_DEFAULT_MODEL;
    const rows: ModelSeed[] = current.rows?.map(row => ({
      ...row, catalogLabel: row.label, ...providerFor(row.id),
    })) ?? fallbackModels;
    // Keep the active list authoritative, including its display names and removals.
    // Promote the newest available GPT generation per family without pinning a release.
    const newest = new Map<string, string>();
    for (const { id } of rows) {
      const family = /^gpt-\d+(?:\.\d+)?-(astra|sol|luna)$/.exec(id)?.[1];
      if (!family) continue;
      const last = newest.get(family);
      if (!last || id.localeCompare(last, 'en', { numeric: true }) > 0) newest.set(family, id);
    }
    const prominent = current.rows
      ? [...new Set([newest.get('astra'), newest.get('sol'), newest.get('luna'), defaultModel,
        ...primaryOrder.filter(id => !id.startsWith('gpt-'))])] : primaryOrder;
    const models = rows.map(row => ({
      ...row, inputModalities: [...row.inputModalities],
      primary: prominent.includes(row.id), default: row.id === defaultModel,
    }));
    const rank = (id: string) => { const n = prominent.indexOf(id); return n === -1 ? prominent.length : n; };
    models.sort((a, b) => rank(a.id) - rank(b.id));
    return { defaultModel, models, catalogSource: current.rows ? current.source!.kind : 'builtin',
      catalogSyncedAt: current.syncedAt, catalogStale: current.stale };
  }

  resolve(modelId?: string) {
    const requested = modelId?.trim();
    const api = this.apiOption();
    const id = !requested || requested === 'auto' ? api?.default ? api.id : this.env.XIAOJIU_CHAT_DEFAULT_MODEL : requested;
    if (api?.id === id) return api;
    const model = this.catalog().models.find(item => item.id === id);
    if (!model) throw new BadRequestException('所选模型不在小九AI可用模型目录中');
    return model;
  }

  /** Do not mix platform credentials or endpoints into the Xiaojiu qualification receipt. */
  apiOption(): XiaojiuModelOption | undefined {
    const { model, label, configured } = directApiSettings();
    if (!configured) return;
    const address = process.env.STUDY_API_BASE_URL?.trim() || 'https://api.deepseek.com';
    const id = 'api-' + createHash('sha256').update(JSON.stringify([address, model])).digest('hex').slice(0, 24);
    return { id, label: label + ' · API', catalogLabel: model, provider: '模型 API', providerKey: 'api', primary: true,
      default: process.env.STUDY_API_DEFAULT === 'true' || this.env.XIAOJIU_CHAT_ENABLED !== 'true', inputModalities: ['text'],
      description: '平台配置的 Chat Completions 接口。发送问题后使用平台 API 配额。' };
  }

  withPlatformApi(catalog: XiaojiuModelCatalog): XiaojiuModelCatalog {
    const api = this.apiOption();
    if (!api) return catalog;
    if (this.env.XIAOJIU_CHAT_ENABLED !== 'true')
      return { models: [api], defaultModel: api.id, catalogSource: 'api-only' };
    const models = catalog.models.map(item => api.default ? { ...item, default: false } : item);
    return { ...catalog, models: [api, ...models], defaultModel: api.default ? api.id : catalog.defaultModel };
  }

  writeCompatibleCatalog(targetPath: string, options?: { textOnly: boolean }) {
    const { source, stale } = this.snapshot();
    // Only an explicitly configured CLI catalog is an override. The native
    // models_cache.json is owned by the running client and includes private metadata.
    if (source?.kind !== 'configured') return null;
    if (stale) throw new BadRequestException('配置的模型目录暂时无法读取。');
    const catalog = compatibleCodexCatalog(source.file);
    if (options?.textOnly && Array.isArray(catalog.models)) for (const value of catalog.models) {
      if (value && typeof value === 'object') (value as Record<string, unknown>).apply_patch_tool_type = null;
    }
    writeFileSync(targetPath, JSON.stringify(catalog));
    return 'model_catalog_json="' + targetPath.replace(/\\/g, '/') + '"';
  }
}
