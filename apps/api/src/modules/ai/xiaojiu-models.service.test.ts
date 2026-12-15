import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { XiaojiuModelsService } from './xiaojiu-models.service';

const six = { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3 Astra', supported_in_api: true, visibility: 'list', input_modalities: ['text', 'image'] };
const deep = { slug: 'deepseek-v4-flash', display_name: 'DeepSeek V4 Flash', supported_in_api: true };
const profile = 'model_provider = "jiuwork"\n';
const operator = resolve(__dirname, '../../../../../scripts/operations/bind-ai-desktop.cjs');
let home: string, cache: string, config: string;
const fixture = vi.hoisted(() => ({ directory: '' }));
vi.mock('node:os', async load => ({
  ...await load<typeof import('node:os')>(), homedir: () => fixture.directory,
}));
function write(models: object[], file = cache) {
  writeFileSync(file, JSON.stringify({ models, identity: 'never-publish-identity', etag: 'private-cache-tag' }));
}

describe('Xiaojiu profile catalog', () => {
  beforeEach(() => {
    home = fixture.directory = mkdtempSync(join(tmpdir(), 'study-models-'));
    cache = join(home, 'models_cache.json');
    config = join(home, 'config.toml');
    vi.stubEnv('CODEX_HOME', home);
    vi.stubEnv('XIAOJIU_MODEL_CATALOG', '');
    vi.stubEnv('XIAOJIU_CHAT_ENABLED', 'true');
    vi.stubEnv('XIAOJIU_CHAT_DEFAULT_MODEL', deep.slug);
    vi.stubEnv('DEEPSEEK_API_KEY', '');
    vi.stubEnv('STUDY_API_KEY', '');
    writeFileSync(config, profile);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it('synchronizes an authoritative list, drops hidden, unsupported, duplicate and reserved IDs, and never exports client internals', () => {
    write([deep, { ...six, model_messages: 'private-prompt' }, { ...six, display_name: 'duplicate' },
      { slug: 'gpt-6.2-astra' }, { slug: 'new-family' }, { slug: 'hidden', visibility: 'hide' },
      { slug: 'unsupported', supported_in_api: false }, { slug: 'teaching-portal-project' }, { slug: 'api-alias' },
      { slug: 'personal-codex' }, { slug: 'auto' }, { slug: '--invalid' }, { slug: 'a\nb' }]);
    const service = new XiaojiuModelsService(), catalog = service.catalog();
    expect(catalog.catalogSource).toBe('xiaojiu-cache');
    expect(catalog.models.map(m => m.id)).toEqual([six.slug, deep.slug, 'gpt-6.2-astra', 'new-family']);
    expect(service.resolve(six.slug)).toMatchObject({ primary: true, label: six.display_name, inputModalities: ['text', 'image'] });
    expect(service.resolve('auto')).toMatchObject({ label: deep.display_name, provider: 'DeepSeek' });
    expect(service.resolve('new-family').providerKey).toBe('other');
    expect(JSON.stringify(catalog)).not.toMatch(/never-publish|private-|models_cache|config.toml/);
    expect(service.writeCompatibleCatalog(join(home, 'copy.json'))).toBeNull();
    expect(existsSync(join(home, 'copy.json'))).toBe(false);
    expect(() => service.resolve('claude-sonnet-5')).toThrow('不在小九AI可用模型目录');
    catalog.models[0].inputModalities.length = 0;
    expect(service.resolve(six.slug).inputModalities).toHaveLength(2);
  });

  it('prefers explicit operator settings over the profile and cache and honors removal of a configured default', () => {
    write([six]);
    const fixed = join(home, 'curated.json');
    write([deep], fixed);
    writeFileSync(config, profile + "model_catalog_json = 'curated.json' # legacy\n");
    const service = new XiaojiuModelsService();
    expect(service.catalog()).toMatchObject({ catalogSource: 'configured', models: [{ id: deep.slug }] });
    expect(() => service.resolve(six.slug)).toThrow();
    const override = join(home, 'override.json');
    write([{ slug: 'qwen-synthetic' }], override);
    vi.stubEnv('XIAOJIU_MODEL_CATALOG', override);
    expect(service.catalog().models.map(m => m.id)).toEqual(['qwen-synthetic']);
    expect(() => service.resolve('auto')).toThrow();
    vi.stubEnv('XIAOJIU_MODEL_CATALOG', '');
    expect(service.catalog().models.map(m => m.id)).toEqual([deep.slug]);
  });

  it('never picks a normal Codex cache, nested provider setting or an unrelated profile', () => {
    write([six]);
    writeFileSync(config, 'model_provider = "openai"\n[profiles.other]\n' + profile);
    const service = new XiaojiuModelsService();
    expect(service.catalog().catalogSource).toBe('builtin');
    expect(() => service.resolve(six.slug)).toThrow();
    writeFileSync(config, profile);
    expect(service.resolve(six.slug).id).toBe(six.slug);
    vi.stubEnv('CODEX_HOME', join(home, 'other'));
    expect(() => service.resolve(six.slug)).toThrow();
  });

  it('marks a failed read stale, keeps a known list only in the same profile, and recovers cleanly', () => {
    write([six, deep]);
    const service = new XiaojiuModelsService();
    expect(service.catalog().catalogStale).toBe(false);
    writeFileSync(cache, '{"models":');
    expect(service.catalog()).toMatchObject({ catalogStale: true, catalogSource: 'xiaojiu-cache', models: [{ id: six.slug }, { id: deep.slug }] });
    unlinkSync(cache);
    expect(service.catalog().catalogStale).toBe(true);
    write([deep]);
    expect(service.catalog()).toMatchObject({ catalogStale: false, models: [{ id: deep.slug }] });
    expect(() => service.resolve(six.slug)).toThrow();
  });

  it('loads at bootstrap, refreshes both kinds of binding once without restarting, and stops observing after shutdown', () => {
    vi.useFakeTimers();
    const bind = (...args: string[]) => execFileSync(process.execPath, [operator, 'a'.repeat(32), ...args], {
      env: { ...process.env, HOME: home, USERPROFILE: home }, stdio: 'pipe', windowsHide: true,
    });
    const service = new XiaojiuModelsService();
    write([deep, six]);
    const started = new Date().toISOString();
    service.onApplicationBootstrap();
    try {
      vi.advanceTimersByTime(5000);
      expect(service.catalog().catalogSyncedAt).toBe(started);
      for (const args of [[], ['--portal-teaching'], ['--portal-teaching']]) {
        const prior = service.catalog().catalogSyncedAt;
        bind(...args);
        vi.advanceTimersByTime(4000);
        const refreshed = service.catalog().catalogSyncedAt!;
        expect(refreshed).not.toBe(prior);
        expect(Date.parse(refreshed)).toBeLessThan(Date.now());
        vi.advanceTimersByTime(2000);
        expect(service.catalog().catalogSyncedAt).toBe(refreshed);
      }
    } finally { service.onModuleDestroy(); }
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a configured standalone API isolated from the Xiaojiu desktop directory', () => {
    write([six]);
    vi.stubEnv('XIAOJIU_CHAT_ENABLED', 'false');
    vi.stubEnv('DEEPSEEK_API_KEY', 'synthetic-test-only');
    const service = new XiaojiuModelsService();
    const result = service.withPlatformApi(service.catalog());
    expect(result).toMatchObject({ catalogSource: 'api-only', models: [{ providerKey: 'api', default: true }] });
    expect(result.catalogSyncedAt).toBeUndefined();
    expect(() => service.resolve(six.slug)).toThrow();
  });
});
