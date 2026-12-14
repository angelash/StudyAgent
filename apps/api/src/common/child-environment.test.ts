import { afterEach, describe, expect, it, vi } from 'vitest';
import { childEnvironment } from './child-environment';

describe('native process capabilities', () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each(['document', 'native', 'image'] as const)('keeps %s dependencies without inheriting the application environment', kind => {
    for (const key of ['DATABASE_URL', 'JWT_SECRET', 'MINIMAX_API_KEY', 'OPENAI_API_KEY', 'STUDY_API_KEY',
      'NODE_OPTIONS', 'PYTHONPATH', 'PYTHONSTARTUP', 'LD_PRELOAD', 'CODEX_API_KEY']) vi.stubEnv(key, 'private-fixture');
    vi.stubEnv('CODEX_HOME', 'fixture-home');
    const env = childEnvironment(kind, 'private-task-directory');
    expect(JSON.stringify(env)).not.toContain('private-fixture');
    expect(env.TMPDIR).toBe('private-task-directory');
    expect(env.CODEX_HOME).toBe(kind === 'image' ? 'fixture-home' : undefined);
    if (kind === 'document') expect(env).toMatchObject({ HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' });
    if (kind === 'native') expect(env.HOME).toBeUndefined();
  });
});
