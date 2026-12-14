import { ServiceUnavailableException } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { terminateChildProcess } from '../../common/terminate-child-process';
import { resolveCodexInvocation } from './codex-command';
import { codexIsolationArgs, isolatedCodexEnvironment } from './codex-isolation';

export type CodexWebStatus = 'ready' | 'login-required' | 'unavailable';
export type CodexWebRequest = { prompt: string; schema: object; timeoutMs: number; signal?: AbortSignal; model?: string };

const unavailable = 'Codex CLI 或独立授权目录不可用，请在服务主机检查安装与配置';
const loginRequired = 'Codex 尚未通过 ChatGPT 授权，请在服务主机运行网页授权命令';
const failed = 'Codex 调用失败，请检查登录、模型权限和使用额度';
const cancelled = '本次对话已取消';
const timedOut = 'Codex 对话超时';
const authOptions = ['-c', 'cli_auth_credentials_store="file"', '-c', 'model_provider="openai"'];
const systemKeys = ['PATH', 'SystemRoot', 'WINDIR', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA',
  'LANG', 'LC_ALL', 'TEMP', 'TMP', 'TMPDIR', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];

/** Shared exclusively with the operator's local login script. No user-supplied executable, arguments or profile. */
export function codexWebInvocation(createHome = false) {
  const configured = process.env.STUDY_CODEX_WEB_HOME?.trim() || resolve(homedir(), '.studyagent-codex');
  const binary = process.env.STUDY_CODEX_WEB_COMMAND?.trim() || 'codex';
  if (!isAbsolute(configured) || (binary !== 'codex' && !isAbsolute(binary))) throw new ServiceUnavailableException(unavailable);
  const home = resolve(configured);
  const invocation = resolveCodexInvocation(binary);
  if (invocation.shell) throw new ServiceUnavailableException(unavailable);
  const excluded = [resolve(homedir(), '.codex'), process.env.CODEX_HOME].filter((path): path is string => !!path);
  if (excluded.some(path => !relative(path, home))) throw new ServiceUnavailableException(unavailable);
  for (let path = home; ; path = dirname(path)) {
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new ServiceUnavailableException(unavailable);
    if (path === dirname(path)) break;
  }
  if (createHome) mkdirSync(home, { recursive: true, mode: 0o700 });
  if (existsSync(home)) {
    const entry = lstatSync(home);
    const real = realpathSync(home);
    const auth = lstatSync(resolve(home, 'auth.json'), { throwIfNoEntry: false });
    if (!entry.isDirectory() || entry.isSymbolicLink() ||
        excluded.some(path => existsSync(path) && !relative(realpathSync(path), real)) ||
        existsSync(resolve(home, 'config.toml')) ||
        (auth && (!auth.isFile() || auth.nlink !== 1))) {
      throw new ServiceUnavailableException(unavailable);
    }
  }
  const env: NodeJS.ProcessEnv = { CODEX_HOME: home };
  for (const key of systemKeys) if (process.env[key] !== undefined) env[key] = process.env[key];
  return { command: invocation.command, home, env, authOptions: [...authOptions] };
}

type Invocation = ReturnType<typeof codexWebInvocation>;
type Result = { code: number | null; text: string };

/** Neither command-line prompts nor raw CLI diagnostics should appear in HTTP errors or task logs. */
function invoke(cli: Invocation, cwd: string, args: string[], timeoutMs: number, signal?: AbortSignal, prompt?: string) {
  return new Promise<Result>((accept, reject) => {
    if (signal?.aborted) return reject(new ServiceUnavailableException(cancelled));
    if (timeoutMs <= 0) return reject(new ServiceUnavailableException(timedOut));
    const grouped = process.platform !== 'win32';
    // Do not discover skills from the operator's ~/.agents directory. The dedicated CODEX_HOME stays absolute.
    const env = isolatedCodexEnvironment(cli.env, cwd);
    const child = spawn(cli.command, args, { cwd, env, windowsHide: true, shell: false, detached: grouped });
    const chunks: Buffer[] = [];
    const limit = prompt === undefined ? 16 * 1024 : 4 * 1024 * 1024;
    let size = 0, settled = false;
    const abort = () => stop(cancelled);
    const timer = setTimeout(() => stop(timedOut), timeoutMs);
    function finish() {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      return true;
    }
    function stop(message: string) {
      if (!finish()) return;
      void terminateChildProcess(child, grouped).then(
        () => reject(new ServiceUnavailableException(message)),
        () => reject(new ServiceUnavailableException('Codex 进程结束未确认，请检查服务主机')),
      );
    }
    function collect(chunk: Buffer) {
      if (settled) return;
      size += chunk.length;
      if (size > limit) return stop(failed);
      chunks.push(chunk);
    }
    signal?.addEventListener('abort', abort, { once: true });
    child.once('error', () => stop(unavailable));
    child.stdin.once('error', () => stop(failed));
    child.stdout.on('data', collect);
    // Login status is emitted on stderr on some CLI versions. Never surface it verbatim.
    if (prompt === undefined) child.stderr.on('data', collect);
    else child.stderr.resume();
    child.once('close', code => {
      if (finish()) accept({ code, text: Buffer.concat(chunks).toString('utf8') });
    });
    child.stdin.end(prompt);
  });
}

async function status(cli: Invocation, cwd: string, timeoutMs: number, signal?: AbortSignal): Promise<CodexWebStatus> {
  if (!existsSync(cli.home)) return 'login-required';
  const result = await invoke(cli, cwd, ['login', ...cli.authOptions, 'status'], timeoutMs, signal);
  if (result.code === 0 && /^Logged in using ChatGPT\s*$/im.test(result.text)) return 'ready';
  if (result.code === 1 && /^Not logged in\s*$/im.test(result.text)) return 'login-required';
  if (result.code === 0 && /^(?:Logged in using |API key configured)/im.test(result.text)) return 'login-required';
  return 'unavailable';
}

async function isolated<T>(run: (cli: Invocation, cwd: string) => Promise<T>) {
  try {
    const cli = codexWebInvocation();
    const cwd = mkdtempSync(resolve(tmpdir(), 'study-codex-web-'));
    try { return await run(cli, cwd); }
    finally { rmSync(cwd, { recursive: true, force: true }); }
  } catch (error) {
    if (error instanceof ServiceUnavailableException) throw error;
    throw new ServiceUnavailableException(unavailable);
  }
}

/** Local login state only. An authenticated CLI may still be offline or out of quota. */
export async function codexWebStatus(): Promise<CodexWebStatus> {
  try { return await isolated((cli, cwd) => status(cli, cwd, 5_000)); }
  catch { return 'unavailable'; }
}

function finalMessage(text: string) {
  let answer = '', complete = false;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); } catch { throw new ServiceUnavailableException(failed); }
    if (event?.type === 'turn.failed') throw new ServiceUnavailableException(failed);
    if (event?.type === 'turn.completed') complete = true;
    if (event?.type === 'item.started' || event?.type === 'item.completed') {
      if (!['agent_message', 'reasoning'].includes(event.item?.type)) throw new ServiceUnavailableException('Codex 返回了不允许的工具操作');
      if (event.type === 'item.completed' && event.item.type === 'agent_message' && typeof event.item.text === 'string') answer = event.item.text.trim();
    }
  }
  if (!complete || !answer) throw new ServiceUnavailableException(failed);
  return answer;
}

/** Only for trusted local usage. The caller applies the same schema and evidence checks as all other routes. */
export async function runCodexWeb(input: CodexWebRequest): Promise<string> {
  if (input.signal?.aborted) throw new ServiceUnavailableException(cancelled);
  if (input.model && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(input.model)) throw new ServiceUnavailableException('Codex 模型配置无效');
  if (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs <= 0 || input.timeoutMs > 2_147_483_647) throw new ServiceUnavailableException(timedOut);
  const deadline = Date.now() + input.timeoutMs;
  return isolated(async (cli, cwd) => {
    const state = await status(cli, cwd, Math.min(input.timeoutMs, 5_000), input.signal);
    if (state !== 'ready') throw new ServiceUnavailableException(state === 'login-required' ? loginRequired : unavailable);
    const args = ['exec', '--ephemeral', '--json', '--ignore-user-config', '--sandbox', 'read-only', '--skip-git-repo-check',
      '--color', 'never', ...cli.authOptions, '-c', 'forced_login_method="chatgpt"',
      '-c', 'mcp_servers={}', '-c', 'developer_instructions="Only return the requested JSON. Never use tools, execute commands or access files."',
      ...codexIsolationArgs()];
    if (input.model) args.push('--model', input.model);
    args.push('-');
    // Some teaching schemas contain optional properties unsupported by strict --output-schema.
    const schema = JSON.stringify(input.schema);
    const prompt = input.prompt.includes(schema) ? input.prompt : input.prompt + '\n<输出schema>' + schema + '</输出schema>';
    const result = await invoke(cli, cwd, args, deadline - Date.now(), input.signal, prompt);
    if (result.code !== 0) throw new ServiceUnavailableException(failed);
    return finalMessage(result.text);
  });
}
