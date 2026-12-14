// Local operator smoke check. A fixed synthetic prompt, never a question from stdin, the web or a student's record.
const { mkdirSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { join, resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');

const root = join(homedir(), '.studyagent-xiaojiu');
const id = randomUUID(), pathFor = suffix => join(root, id + suffix);
const marker = 'SA-' + id.slice(0, 8);
function read(path, budget) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > budget || stat.nlink !== 1) throw Error('invalid response');
  return JSON.parse(readFileSync(path, 'utf8'));
}
function fresh() {
  const heartbeat = read(join(root, 'plugin.json'), 512);
  return heartbeat?.v === 1 && typeof heartbeat.at === 'number' && Math.abs(heartbeat.at - Date.now()) < 20_000;
}
function clean() {
  for (const suffix of ['.request.json', '.tmp', '.result.json', '.claim']) {
    try { unlinkSync(pathFor(suffix)); } catch { /* Only this probe's temporary files. */ }
  }
}
async function main() {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const stat = lstatSync(root);
  if (!stat.isDirectory() || stat.isSymbolicLink() || process.platform !== 'win32' && stat.mode & 0o077) throw Error();
  if (!fresh()) {
    console.error('未检测到小九插件在线。请在小九 AI 中从文件夹导入 scripts/xiaojiu-plugin/dist 并打开「StudyAgent 对话」。');
    return 2;
  }
  const createdAt = Date.now(), expiresAt = createdAt + 300_000;
  const projectPath = resolve(__dirname, '../..');
  const message = 'StudyAgent 连接自检。不要使用任何工具，不访问文件。请计算 17 加 25，只回复标记 ' + marker + ' 和结果。';
  process.once('exit', clean);
  process.once('SIGINT', () => process.exit(130));
  writeFileSync(pathFor('.tmp'), JSON.stringify({ v: 1, id, projectPath, message, createdAt, expiresAt }), { flag: 'wx', mode: 0o600 });
  renameSync(pathFor('.tmp'), pathFor('.request.json'));
  console.log('已提交本机自检，请在小九「StudyAgent 对话」核对并确认。会话标记 ' + marker + '，最多等待 5 分钟。');
  while (Date.now() < expiresAt) {
    const result = read(pathFor('.result.json'), 3_200_000);
    if (result) {
      if (result.v !== 1 || result.id !== id) throw Error();
      const valid = result.status === 'ok' && typeof result.output === 'string' &&
        result.output.includes(marker) && /(?:^|\D)42(?:\D|$)/.test(result.output.replaceAll(marker, ''));
      if (valid) {
        console.log('已收到对应轮次的标记和答案 42。请在小九的 StudyAgent 项目下查看这条可见会话。');
        return 0;
      }
      const reason = result.status === 'declined' ? '你已拒绝本次发送。' : result.status === 'workspace-missing'
        ? '请检查小九 AI 中是否有且仅有一个与仓库真实路径匹配的 StudyAgent 项目。' : '未得到符合预期的回答。';
      console.error(reason);
      return 1;
    }
    if (!fresh()) throw Error();
    await sleep(500);
  }
  console.error('自检已超时，请先查看小九项目中的会话再决定是否重试。');
  return 1;
}
main().then(status => { process.exitCode = status; }).catch(() => {
  console.error('自检未完成。请核对本机用户目录、插件状态及项目路径。');
  process.exitCode = 2;
});
