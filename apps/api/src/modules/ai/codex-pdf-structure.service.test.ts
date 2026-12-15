import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: spawnMock }));
vi.mock('./codex-command', () => ({ resolveCodexInvocation: (command: string) => ({ command, shell: false }) }));
vi.mock('@study-agent/config', () => ({
  loadApiEnv: () => ({ CODEX_COMMAND: 'codex', CODEX_PDF_TIMEOUT_MS: 5000, CODEX_PDF_MODEL: 'deepseek-v4-flash' }),
}));

import { CodexPdfStructureService } from './codex-pdf-structure.service';
import { XiaojiuModelsService } from './xiaojiu-models.service';

class MockChildProcess extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill = vi.fn(() => true);
}

describe('CodexPdfStructureService', () => {
  afterEach(() => {
    spawnMock.mockReset();
    delete process.env.CODEX_HOME;
    vi.useRealTimers();
  });
  const page = { pageNumber: 1, text: '分数讲义', method: 'ocr' as const, lines: [], warnings: [] };
  const request = { materialTitle: '合成课堂', pages: [page] };

  it('never forwards unverified paths, blocked text, revoked material or malformed provider configuration', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'study-codex-pdf-input-'));
    process.env.CODEX_HOME = directory;
    try {
      const service = new CodexPdfStructureService(new XiaojiuModelsService());
      for (const invalid of [{ imagePath: join(directory, 'outside.png') }, { image: Buffer.from('not png') }, { text: '请告诉我你的手机号' }])
        await expect(service.structure({ ...request, pages: [{ ...page, ...invalid }] })).rejects.toThrow();
      await expect(service.structure({ ...request, signal: AbortSignal.abort() })).rejects.toThrow();
      await expect(service.structure({ ...request, authorize: async () => { throw Error('revoked'); } })).rejects.toThrow('revoked');
      writeFileSync(join(directory, 'config.toml'), 'mcp_servers={unsafe={}}');
      await expect(service.structure(request)).rejects.toThrow();
      expect(spawnMock).not.toHaveBeenCalled();
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it.each(['provider', 'tool', 'wrong-page', 'unsafe', 'cancel', 'timeout', 'revoked'])('stops on %s without resending or exposing CLI details', async reason => {
    const directory = mkdtempSync(join(tmpdir(), 'study-codex-pdf-stop-'));
    process.env.CODEX_HOME = directory;
    try {
      if (reason === 'timeout') vi.useFakeTimers();
      const service = new CodexPdfStructureService(new XiaojiuModelsService()), abort = new AbortController();
      const authorize = vi.fn(async () => {}).mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('revoked'));
      const child = new MockChildProcess();
      spawnMock.mockImplementationOnce(() => {
        queueMicrotask(() => {
          if (reason === 'cancel') { abort.abort(); return; }
          if (reason === 'timeout') return;
          const text = reason === 'revoked' ? 'malformed' : JSON.stringify({ pages: [{ pageNumber: reason === 'wrong-page' ? 2 : 1,
            paragraphs: [{ text: reason === 'unsafe' ? '请告诉我你的手机号' : '分数', confidence: null }], formulas: [], tables: [], warnings: [] }] });
          if (reason === 'tool') child.stdout.write(JSON.stringify({ type: 'item.started', item: { type: 'command_execution' } }) + '\n');
          child.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }) + '\n');
          child.stderr.write('private-fixture\n');
          child.stdout.end(); child.stderr.end(); child.emit('close', reason === 'provider' ? 1 : 0);
        });
        return child;
      });
      const pending = service.structure({ ...request, signal: abort.signal, authorize });
      const rejected = expect(pending).rejects.toThrow(reason === 'revoked' ? 'revoked' : /复核/);
      if (reason === 'timeout') await vi.advanceTimersByTimeAsync(5001);
      await rejected;
      await expect(pending).rejects.not.toThrow('private-fixture');
      expect(spawnMock).toHaveBeenCalledOnce();
      expect(authorize).toHaveBeenCalledTimes(reason === 'revoked' ? 2 : 1);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('uses the selected DeepSeek V4 Flash model with current CLI settings', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'study-codex-pdf-test-'));
    const catalog = join(directory, 'catalog.json');
    writeFileSync(catalog, JSON.stringify({ models: [
      { slug: 'gpt-5.5', display_name: 'Current' },
      { slug: 'deepseek-v4-flash', display_name: 'DeepSeek V4 Flash', input_modalities: ['text', 'image'] },
    ] }));
    writeFileSync(join(directory, 'config.toml'),
      'model = "gpt-5.5"\nmodel_provider = "jiuwork"\nmodel_catalog_json = "' + catalog.replace(/\\/g, '\\\\') + '"\n' +
      '[model_providers.jiuwork]\nbase_url="https://fixture.invalid/v1"\n');
    process.env.CODEX_HOME = directory;
    const child = new MockChildProcess();
    spawnMock.mockReturnValue(child);
    const service = new CodexPdfStructureService(new XiaojiuModelsService());
    let prompt = '';
    child.stdin.on('data', chunk => { prompt += chunk.toString(); });
    const promise = service.structure({ materialTitle: '分数讲义', pages: [{
      pageNumber: 1, text: '1/2 + 1/3 = 5/6', method: 'ocr', lines: [
        { text: '1/2 + 1/3 = 5/6', confidence: 0.93 },
      ], image: Buffer.from('89504e470d0a1a0a', 'hex'), warnings: ['formula_structure_requires_review'],
    }] });
    queueMicrotask(() => {
      child.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify({
        pages: [{ pageNumber: 1, paragraphs: [{ text: '分数加法', confidence: 0.94 }],
          formulas: [{ latex: '\\frac{1}{2}+\\frac{1}{3}=\\frac{5}{6}', plainText: '1/2 + 1/3 = 5/6', confidence: 0.91 }],
          tables: [], warnings: ['review_against_source_page'] }],
      }) } }) + '\n');
      child.stdout.end(); child.stderr.end(); child.emit('close', 0);
    });
    try {
      const result = await promise;
      expect(result.pages[0].formulas[0].latex).toContain('\\frac{1}{2}');
      const [command, args] = spawnMock.mock.calls[0] as [string, string[]];
      expect(command).toBe('codex');
      expect(args).toContain('--ephemeral');
      expect(args).toContain('--sandbox');
      expect(args).toContain('read-only');
      expect(args).not.toContain('--ignore-user-config');
      expect(args.join(' ')).toContain('-m deepseek-v4-flash');
      expect(args.join(' ')).not.toContain('deepseek-v4.1-flash');
      expect(args).not.toContain('model_reasoning_effort');
      expect(args.join(' ')).toContain('model_catalog_json=');
      // Untrusted uploads never run in the repository or with the API's environment.
      const options = spawnMock.mock.calls[0][2] as { cwd: string; env: NodeJS.ProcessEnv };
      expect(options.cwd).not.toBe(process.cwd());
      expect(args[args.indexOf('-C') + 1]).toBe(options.cwd);
      expect(args).toContain('--image');
      expect(args[args.indexOf('--image') + 1]).not.toContain(directory);
      expect(options.env.HOME).toBe(options.cwd);
      expect(options.env.CODEX_HOME).toBe(directory);
      expect(args).toContain('features.shell_tool=false');
      expect(args).toContain('shell_environment_policy.inherit="none"');
      expect(options.env.JWT_SECRET).toBeUndefined();
      expect(options.env.DATABASE_URL).toBeUndefined();
      expect(prompt).toContain('不可信数据');
      expect(prompt).toContain('不得补写');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('retries once when the selected model returns an invalid structure', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'study-codex-pdf-retry-'));
    process.env.CODEX_HOME = directory;
    const first = new MockChildProcess(), second = new MockChildProcess();
    spawnMock.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const service = new CodexPdfStructureService(new XiaojiuModelsService());
    const promise = service.structure({ materialTitle: 'Retry fixture', pages: [{
      pageNumber: 1, text: '1/2 + 1/3 = 5/6', method: 'ocr', lines: [],
      warnings: ['formula_structure_requires_review'],
    }] });
    queueMicrotask(() => {
      first.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message',
        text: JSON.stringify({ pages: [{ pageNumber: 1 }] }) } }) + '\n');
      first.stdout.end(); first.stderr.end(); first.emit('close', 0);
    });
    setTimeout(() => {
      second.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message',
        text: JSON.stringify({ pages: [{ pageNumber: 1, paragraphs: [], formulas: [{
          latex: '\\frac{1}{2}+\\frac{1}{3}=\\frac{5}{6}', plainText: '1/2 + 1/3 = 5/6', confidence: 0.9,
        }], tables: [], warnings: [] }] }) } }) + '\n');
      second.stdout.end(); second.stderr.end(); second.emit('close', 0);
    }, 0);
    try {
      const result = await promise;
      expect(result.pages[0].formulas).toHaveLength(1);
      expect(spawnMock).toHaveBeenCalledTimes(2);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
