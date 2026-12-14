// Local operator only. No bearer credentials or inherited app profiles are involved.
const { homedir } = require('node:os');
const { mkdirSync, lstatSync, renameSync, writeFileSync, unlinkSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { join } = require('node:path');

const input = process.argv[2];
const option = process.argv[3];
if (!/^(?:[a-f0-9]{32}|off)$/.test(input ?? '') || (process.argv.length !== 3 &&
    (input === 'off' || process.argv.length !== 4 || !['--portal', '--portal-project'].includes(option)))) {
  console.error('在本人独立助教的“模型连接”中查看配对码。使用 npm run ai:bind -- <配对码> [--portal | --portal-project] 或 npm run ai:bind -- off');
  process.exit(1);
}
const dir = join(homedir(), '.studyagent-xiaojiu');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const stat = lstatSync(dir);
if (stat.isSymbolicLink() || !stat.isDirectory() || process.platform !== 'win32' && (stat.mode & 0o077)) {
  throw Error('请使用本机账户的私有目录，禁止使用链接或共享目录');
}
const target = join(dir, 'account.json');
if (input === 'off') {
  try { unlinkSync(target); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  console.log('已解绑本机小九和 Codex 通道。已有小九会话及 Codex 登录状态保留。');
} else {
  const tmp = join(dir, randomUUID() + '.tmp');
  const portal = option === '--portal-project' ? 'project' : option === '--portal' ? 'answer' : undefined;
  writeFileSync(tmp, JSON.stringify({ v: 1, pairCode: input, generation: randomUUID(), portal }), { mode: 0o600, flag: 'wx' });
  renameSync(tmp, target);
  console.log('已将本机桌面通道绑定至指定账号，替换此前配对。请在“模型连接”中刷新状态。');
  if (portal) console.log('已允许该账号通过本机工作台单轮提问。');
  if (portal === 'project') console.log('已允许本机网页在工作台的 StudyAgent 项目发起对话。桌面智能体可能使用本机工具。');
}
