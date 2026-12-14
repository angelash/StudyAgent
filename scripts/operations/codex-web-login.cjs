#!/usr/bin/env node
// Use under the same local OS account as the API process. No HTTP callback or token handling by StudyAgent.
const { spawnSync } = require('node:child_process');
const { existsSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { resolve } = require('node:path');

async function main() {
  const action = process.argv[2] ?? 'login';
  if (!['login', 'status', 'logout'].includes(action) || process.argv.length > 3) {
    console.error('用法：node scripts/operations/codex-web-login.cjs [login|status|logout]');
    return 2;
  }
  const root = resolve(__dirname, '../..');
  if (existsSync(resolve(root, '.env'))) process.loadEnvFile(resolve(root, '.env'));
  const source = resolve(root, 'apps/api/src/modules/ai/codex-web.ts');
  const compiled = resolve(root, 'apps/api/dist/apps/api/src/modules/ai/codex-web.js');
  let target = compiled;
  if (existsSync(source)) {
    try { require('tsx/cjs'); target = source; }
    catch (error) { if (error.code !== 'MODULE_NOT_FOUND' || !existsSync(compiled)) throw error; }
  }
  const { codexWebInvocation, codexWebStatus } = require(target);
  if (action !== 'status') {
    if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY) {
      console.error('请在服务主机的交互式终端中操作，授权信息不能通过日志或网页转发。');
      return 2;
    }
    const cli = codexWebInvocation(action === 'login');
    if (action === 'login' && await codexWebStatus() === 'ready') {
      console.log('StudyAgent 的 Codex 已通过 ChatGPT 登录。更换账号前请先执行 logout。');
      return 0;
    }
    if (action === 'logout' && !existsSync(cli.home)) {
      console.log('StudyAgent 的 Codex 独立环境尚未登录。');
      return 0;
    }
    const cwd = mkdtempSync(resolve(tmpdir(), 'study-codex-login-'));
    try {
      const args = [action, ...cli.authOptions];
      if (action === 'login') args.push('-c', 'forced_login_method="chatgpt"');
      const child = spawnSync(cli.command, args, { cwd, env: cli.env, shell: false, stdio: 'inherit' });
      if (child.error || child.status !== 0) throw Error('cli_failed');
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  }
  const state = await codexWebStatus();
  if (state === 'unavailable') throw Error('cli_unavailable');
  console.log(state === 'ready' ? 'StudyAgent 的 Codex 已通过 ChatGPT 登录。生成能力需另行测试。' : 'StudyAgent 的 Codex 尚未通过 ChatGPT 登录。');
  return state === (action === 'logout' ? 'login-required' : 'ready') ? 0 : 1;
}

main().then(code => { process.exitCode = code; }).catch(() => {
  console.error('Codex 授权操作失败。请检查官方 Codex CLI、独立授权目录及本机网络。');
  process.exitCode = 2;
});
