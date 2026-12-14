const { test } = require('node:test');
const assert = require('node:assert/strict');
const {evaluate, completeList}=require('./check-ci-status.cjs');

const sha='1'.repeat(40),other='2'.repeat(40);
function green(){
  const result={head_sha:sha,status:'completed',conclusion:'success'};
  const verify={...result,name:'Verify',id:11,check_suite_id:23,event:'push',head_branch:'main',path:'.github/workflows/verify.yml'};
  const checks=['application','postgres','browser (1)','browser (2)','browser (3)','browser (4)'].map(name=>({
    ...result,name,app:{slug:'github-actions'},check_suite:{id:23},
  }));
  return {sha,head:sha,remote:sha,runs:[verify],checks};
}
test('requires all six jobs of the exact main workflow',()=>{
  assert.equal(evaluate(green()).code,0);
  for (let n=0;n<6;n++){
    const data=green();
    data.checks.splice(n,1);
    assert.equal(evaluate(data).code,2);
  }
});
for(const conclusion of ['skipped','neutral','cancelled','failure','timed_out','action_required','stale',null]){
  test('blocks a completed job with conclusion '+conclusion,()=>{
    const data=green();
    data.checks[0].conclusion=conclusion;
    assert.equal(evaluate(data).code,1);
  });
}
test('does not substitute a similarly named job or an older run',()=>{
  for(const replacement of [{app:{slug:'other'}},{check_suite:{id:22}},{head_sha:other},{name:'browser (5)'}]){
    const data=green();
    Object.assign(data.checks[2],replacement);
    assert.equal(evaluate(data).code,2);
  }
  const data=green();
  data.runs.unshift({...data.runs[0],id:12,check_suite_id:24,status:'in_progress',conclusion:null});
  assert.equal(evaluate(data).code,2);
});
test('checks the workflow path, trigger, local head and remote head',()=>{
  for (const override of [{sha:other},{remote:other},{head:other},{runs:[]},{checks:[]}]){
    assert.equal(evaluate({...green(),...override}).code,2);
  }
  for (const override of [{name:'Other'},{event:'pull_request'},{head_branch:'dev'},{path:'.github/workflows/fake.yml'},{head_sha:other}]){
    const data=green();
    Object.assign(data.runs[0],override);
    assert.equal(evaluate(data).code,2);
  }
});
test('holds incomplete jobs, repeated jobs, extra failures and a pending workflow',()=>{
  for(const key of ['checks','runs']){
    const data=green();
    Object.assign(data[key][0],{status:'queued',conclusion:null});
    assert.equal(evaluate(data).code,2);
  }
  const data=green();
  data.checks.push({...data.checks[0]});
  assert.equal(evaluate(data).code,2);
  Object.assign(data.checks.at(-1),{name:'additional',conclusion:'cancelled'});
  assert.equal(evaluate(data).code,1);
});
test('refuses truncated or malformed GitHub pages',()=>{
  assert.throws(()=>completeList({total_count:7,check_runs:green().checks},'check_runs'));
  assert.throws(()=>completeList(null,'check_runs'));
  assert.equal(completeList({total_count:6,check_runs:green().checks},'check_runs').length,6);
});
