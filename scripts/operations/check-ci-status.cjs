#!/usr/bin/env node
// Release requires the current main revision and a complete, successful Verify suite on that revision.
// Exit 1 = known failure, exit 2 = incomplete, stale or unverifiable.
const { spawnSync } = require('node:child_process');

const expected = ['application', 'postgres', ...Array.from({length:4},(_,i)=>'browser ('+(i+1)+')')];
const unknown = reason => ({ code:2, reason });
function evaluate({ sha, head, remote, runs, checks }) {
  if (!/^[0-9a-f]{40}$/.test(sha) || sha !== head || sha !== remote)
    return unknown('目标提交、本地 HEAD 和远端 main 必须一致');
  if (!Array.isArray(checks) || !Array.isArray(runs)) return unknown('没有可核实的检查记录');
  const verify = runs.filter(run => run.head_sha === sha && run.head_branch === 'main' && run.name === 'Verify'
    && run.path === '.github/workflows/verify.yml' && ['push','workflow_dispatch'].includes(run.event))
    .sort((a,b)=>b.id-a.id)[0];
  if (!verify || !Number.isSafeInteger(verify.id) || !Number.isSafeInteger(verify.check_suite_id))
    return unknown('缺少对应提交的 Verify 工作流');
  if (checks.some(c=>c.head_sha!==sha)) return unknown('检查记录包含其他提交');
  const actions = checks.filter(c=>c.app?.slug==='github-actions');
  const suite = actions.filter(c=>c.check_suite?.id===verify.check_suite_id);
  const failed = [...actions,verify].filter(c=>c.status==='completed' && c.conclusion!=='success');
  if (failed.length) return {code:1,reason:'存在未成功的检查 '+failed.map(c=>c.name+' ('+c.conclusion+')').join(', ')};
  const missing = expected.filter(name=>suite.filter(c=>c.name===name).length!==1);
  if (missing.length) return unknown('必需检查缺失或重复 '+missing.join(', '));
  if ([...actions,verify].some(c=>c.status!=='completed' || c.conclusion!=='success'))
    return unknown('工作流或检查仍未完成');
  return {code:0,reason:'目标提交的 Verify 六项和其他 GitHub Actions 检查均已通过'};
}

function git(args) {
  const result=spawnSync('git',args,{encoding:'utf8',windowsHide:true,timeout:30000});
  if (result.status!==0) throw Error('无法确认 Git 版本');
  return result.stdout.trim();
}
function repositorySlug() {
  const remote=git(['remote','get-url','origin']);
  const match=/github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(remote);
  if (!match) throw Error('无法确认 GitHub 仓库');
  return match[1]+'/'+match[2];
}
async function github(route) {
  const gh=spawnSync('gh',['api',route],{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16*1024*1024});
  if (gh.status===0) return JSON.parse(gh.stdout);
  const token=process.env.GITHUB_TOKEN;
  if (!token) throw Error('无法通过 GitHub CLI 读取检查，请核对连接与登录状态');
  const response=await fetch('https://api.github.com/'+route,{
    headers:{Accept:'application/vnd.github+json',Authorization:'Bearer '+token,'X-GitHub-Api-Version':'2022-11-28'},
    signal:AbortSignal.timeout(30000),redirect:'error',
  });
  if (!response.ok) throw Error('GitHub API 请求失败 '+response.status);
  return response.json();
}
function completeList(data, field) {
  const list=data?.[field];
  if (!Array.isArray(list) || list.length!==data.total_count) throw Error('GitHub 返回的检查列表不完整');
  return list;
}
async function main() {
  const arg=process.argv[2] ?? 'HEAD';
  if (arg!=='HEAD' && !/^[a-f0-9]{7,40}$/i.test(arg)) throw Error('请提供 HEAD 或提交哈希');
  const sha=git(['rev-parse','--verify',arg+'^{commit}']);
  const slug=repositorySlug(), base='repos/'+slug+'/';
  const [runs,checks]=await Promise.all([
    github(base+'actions/workflows/verify.yml/runs?branch=main&head_sha='+sha+'&per_page=100').then(r=>completeList(r,'workflow_runs')),
    github(base+'commits/'+sha+'/check-runs?filter=latest&per_page=100').then(r=>completeList(r,'check_runs')),
  ]);
  const remote=git(['ls-remote','--exit-code','origin','refs/heads/main']).split(/\s/)[0];
  const result=evaluate({sha,head:git(['rev-parse','HEAD']),remote,runs,checks});
  console.log('CI '+slug+'@'+sha);
  for (const run of checks) console.log('  '+(run.status==='completed'?run.conclusion:run.status)+'  '+run.name);
  console.log((result.code ? '发布检查未通过，' : '')+result.reason);
  process.exitCode=result.code;
}
module.exports={evaluate,completeList};
if (require.main===module) main().catch(error=>{console.error('无法确认发布条件，'+error.message);process.exitCode=2;});
