import { describe, expect, it } from 'vitest';
import { assertProductionApiEnv, loadApiEnv } from '@study-agent/config';

describe('production configuration', () => {
  it('refuses the published development JWT secret and short secrets only when NODE_ENV is production', () => {
    expect(() => assertProductionApiEnv(loadApiEnv({}), 'production')).toThrow(/JWT_SECRET/);
    expect(() => assertProductionApiEnv(loadApiEnv({ JWT_SECRET: 'short-private-value' }), 'production')).toThrow(/JWT_SECRET/);
    expect(() => assertProductionApiEnv(loadApiEnv({ JWT_SECRET: 'p'.repeat(32) }), 'production')).not.toThrow();
    expect(() => assertProductionApiEnv(loadApiEnv({}), 'development')).not.toThrow();
    expect(() => assertProductionApiEnv(loadApiEnv({}), undefined)).not.toThrow();
  });
});
