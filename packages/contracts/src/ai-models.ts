export type XiaojiuTextCheckReason = 'not-checked' | 'report-unavailable' | 'report-invalid' |
  'catalog-changed' | 'connection-changed' | 'request-failed';

export type XiaojiuTextCheck = {
  status: 'unknown' | 'passed' | 'failed';
  checkedAt: string | null;
  expiresAt: string | null;
  historical: boolean;
  reason: XiaojiuTextCheckReason | null;
};

export type XiaojiuModelOption = {
  id: string;
  label: string;
  catalogLabel: string;
  description: string;
  provider: 'OpenAI' | 'xAI' | '智谱' | 'DeepSeek' | 'Anthropic' | '小米' | '通义千问' | '其他' | '个人连接' | '模型 API';
  providerKey: 'openai' | 'xai' | 'zhipu' | 'deepseek' | 'anthropic' | 'xiaomi' | 'qwen' | 'other' | 'personal' | 'api';
  primary: boolean;
  default: boolean;
  inputModalities: string[];
  textCheck?: XiaojiuTextCheck;
};

export type XiaojiuModelCatalog = {
  defaultModel: string;
  models: XiaojiuModelOption[];
  catalogSource?: 'xiaojiu-cache' | 'configured' | 'builtin' | 'api-only';
  catalogSyncedAt?: string;
  catalogStale?: boolean;
  textCheck?: {
    scope: 'anonymous-text-json';
    receiptFingerprint: string | null;
    completedAt: string | null;
    passed: number;
    failed: number;
    unknown: number;
    allModelsPassed: boolean | null;
    reason: XiaojiuTextCheckReason | null;
  };
};
