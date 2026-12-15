// Local operator only. No bearer credentials or inherited app profiles are involved.
const { homedir } = require('node:os');
const { mkdirSync, lstatSync, renameSync, writeFileSync, unlinkSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { join } = require('node:path');

const input = process.argv[2];
const option = process.argv[3];
const remove = input === 'off' || input === 'teaching-off';
if (!/^(?:[a-f0-9]{32}|off|teaching-off)$/.test(input ?? '') || (process.argv.length !== 3 &&
    (remove || process.argv.length !== 4 || !['--portal', '--portal-project', '--portal-project-https', '--portal-teaching'].includes(option)))) {
  console.error('在本人独立助教的“模型连接”中查看配对码。使用 npm run ai:bind -- <配对码> [--portal | --portal-project | --portal-project-https | --portal-teaching] 或 npm run ai:bind -- teaching-off / off');
  process.exit(1);
}
const dir = join(homedir(), '.studyagent-xiaojiu');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const stat = lstatSync(dir);
if (stat.isSymbolicLink() || !stat.isDirectory() || process.platform !== 'win32' && (stat.mode & 0o077)) {
  throw Error('请使用本机账户的私有目录，禁止使用链接或共享目录');
}
const teaching = option === '--portal-teaching';
const target = join(dir, teaching ? 'teaching.json' : 'account.json');
if (remove) {
  for (const name of input === 'off' ? ['teaching.json', 'account.json'] : ['teaching.json']) {
    try { unlinkSync(join(dir, name)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  console.log(input === 'off' ? '已取消本机教学、独立助教和 Codex 配对，已有会话及登录保留。' : '已取消本机小九教学授权，保留独立助教配对及已有会话。');
} else {
  const tmp = join(dir, randomUUID() + '.tmp');
  const httpsProject = option === '--portal-project-https';
  const portal = teaching ? 'teaching' : option === '--portal-project' || httpsProject ? 'project' : option === '--portal' ? 'answer' : undefined;
  writeFileSync(tmp, JSON.stringify({ v: 1, pairCode: input, generation: randomUUID(), portal, ...(httpsProject ? { httpsProject } : {}) }),
    { mode: 0o600, flag: 'wx' });
  renameSync(tmp, target);
  if (teaching) {
    console.log('已单独授权这个成人账号通过本机和公网 HTTPS 使用小九项目建课和课堂提问，替换原教学授权。');
    console.log('内容会留在小九，小九可读取建课任务文件并可能使用本机工具。仅授权本人可信账号。运行 npm run ai:bind -- teaching-off 关闭。');
    return;
  }
  console.log('已将本机桌面通道绑定至指定账号，替换此前独立助教配对。教学授权单独管理。');
  if (portal) console.log('已允许该账号通过本机工作台单轮提问。');
  if (portal === 'project') console.log('已允许本机网页在工作台的 StudyAgent 项目发起对话。桌面智能体可能使用本机工具。');
  if (httpsProject) console.log('已允许该成人账号通过受信任的 HTTPS 网页逐次确认独立即时助教的项目对话。使用 --portal-project 可恢复仅本机授权。');
}
