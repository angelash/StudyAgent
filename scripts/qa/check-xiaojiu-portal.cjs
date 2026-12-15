// Explicit local diagnostics only. The default does not create conversations.
const { existsSync } = require('node:fs');
const { resolve } = require('node:path');

async function main() {
  const option = process.argv[2] || 'status';
  const model = process.argv[3];
  if (process.argv.length > 4 || !['status', 'answer', 'project'].includes(option) || (model && option !== 'project')) {
    console.error('npm run ai:check-portal -- status | answer | project [modelId]');
    return 2;
  }
  const root = resolve(__dirname, '../..');
  if (existsSync(resolve(root, '.env'))) process.loadEnvFile(resolve(root, '.env'));
  require('tsx/cjs');
  const { checkPortal, portalProbe, desktopModelSchema } = require(resolve(root, 'apps/api/src/modules/ai/xiaojiu-portal.ts'));
  if (model !== undefined && !desktopModelSchema.safeParse(model).success) return 2;
  const result = option === 'status' ? await checkPortal(true, true) : await portalProbe(option === 'project', model);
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
