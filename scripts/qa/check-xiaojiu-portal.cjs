// Explicit local diagnostics only. The default does not create conversations.
const { existsSync } = require('node:fs');
const { resolve } = require('node:path');

async function main() {
  const option = process.argv[2] || 'status';
  if (process.argv.length > 3 || !['status', 'answer', 'project'].includes(option)) {
    console.error('npm run ai:check-portal -- status | answer | project');
    return 2;
  }
  const root = resolve(__dirname, '../..');
  if (existsSync(resolve(root, '.env'))) process.loadEnvFile(resolve(root, '.env'));
  require('tsx/cjs');
  const { checkPortal, portalProbe } = require(resolve(root, 'apps/api/src/modules/ai/xiaojiu-portal.ts'));
  const result = option === 'status' ? await checkPortal(true, true) : await portalProbe(option === 'project');
  console.log(JSON.stringify({ mode: option, ...result }));
  if (result.portalProject === 'unmapped') console.log('请在工作台登记 StudyAgent 项目并映射到桌面实际工作区。');
  if (result.portal === 'unauthorized') console.log('请核对本机工作台终端凭据。');
  if (option === 'status') return result.portal === 'ready' && result.portalProject === 'ready' ? 0 : 1;
  return result.verified ? 0 : 1;
}

main().then(code => { process.exitCode = code; }).catch(() => {
  console.error('自检未能核实结果。请先核对小九工作台中的实际任务，勿重复提交。');
  process.exitCode = 2;
});
