import { expect, test, type Page } from '@playwright/test';
import { syntheticFamilyHeaders } from './synthetic-family';
import { browserEvidence } from './evidence';

async function open(page: Page, practice = false) {
  const principal = 'scratch-' + crypto.randomUUID() + '@local.test', credential = 'Follow-' + crypto.randomUUID();
  const registration = await page.request.post('/api/auth/register', { headers: await syntheticFamilyHeaders(page), data: { principal, credential } });
  expect(registration.status()).toBe(201);
  const { token } = (await registration.json()).data;
  await page.addInitScript(() => localStorage.setItem('studyagent.classroom.tour', 'done'));
  await page.goto('/parent/login');
  await page.getByLabel('登录账号').fill(principal);
  await page.getByLabel('密码', { exact: true }).fill(credential);
  await page.getByRole('button', { name: '登录，查看学习记录 →' }).click();
  await expect(page).toHaveURL(/\/studio(?:\?|$)/);
  await page.goto('/studio/classroom?lesson=soc-1-1-1' + (practice ? '&tab=practice' : ''));
  await expect(page.locator('.cl-room')).toBeVisible();
  await expect(page).toHaveURL(/session=/);
  const id = new URL(page.url()).searchParams.get('session');
  return async () => {
    const response = await page.request.get('/api/learning/classroom/sessions/' + id, { headers: { authorization: 'Bearer ' + token } });
    expect(response.status()).toBe(200);
    return (await response.json()).data;
  };
}

async function draw(page:Page,lines:number[][][]) {
  const canvas=page.locator('.cl-scratch .answer-drawing-canvas');
  await canvas.scrollIntoViewIfNeeded();
  const box=(await canvas.boundingBox())!;
  for(const line of lines) {
    for(const [i,[x,y]] of line.entries()){
      await page.mouse.move(box.x+x*box.width/640,box.y+y*box.height/420,{steps:i?4:1});
      if(!i)await page.mouse.down();
    }
    await page.mouse.up();
  }
}
const fraction=[
  [[160,65],[185,45],[185,142]],
  [[120,177],[252,177]],
  [[215,214],[188,226],[171,247],[159,277],[158,313],[166,336],[183,345],[203,340],[218,318],[217,296],[204,282],[181,282],[161,297]]
];

test('笔迹在断网时保留，校对前不复判，首答后可改正分母并回看每版，提问须手动发送',async({page})=>{
  test.setTimeout(140000);
  const saved=await open(page,true);
  const evidence=browserEvidence('classroom-scratch');
  const {classroomAnswerKey}=require('../../apps/api/dist/apps/api/src/modules/learning/classroom-curriculum.js');
  const first=(await saved()).lesson.questions[0];
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  const text=page.getByRole('textbox',{name:'校对后的演算',exact:true});
  const check=page.getByLabel('我已逐行校对');
  const turns:Record<string,unknown>[]=[];
  page.on('request',req=>{if(req.method()==='POST' && req.url().endsWith('/turns'))turns.push(req.postDataJSON());});
  await page.getByText('演算草稿',{exact:true}).click();
  await draw(page,fraction);
  await button('识别笔迹').click();
  const recognized=page.getByRole('textbox',{name:'本机识别稿',exact:true});
  await expect(recognized).toHaveValue('1/6');
  const reference=await page.locator('.cl-scratch .answer-drawing-canvas').screenshot();
  await page.getByLabel('本机参照图').setInputFiles({name:'local-only.png',mimeType:'image/png',buffer:reference});
  await expect(page.getByAltText('演算时使用的本机参照')).toBeVisible();
  const before=await recognized.inputValue();
  await page.context().setOffline(true);
  await text.fill('1/5 + 1/6 = 1/3');
  await check.check();
  await expect(button('保存并逐行复判')).toBeDisabled();
  const attempted=page.waitForRequest(req=>req.method()==='POST'&&req.url().endsWith('/scratch'));
  await button('保存校对版本').click();
  const fields=(await attempted).postDataJSON();
  expect(Object.keys(fields).sort()).toEqual(['correctedText','previousCount','questionId','recognitionText','requestKey','review','strokes']);
  expect(fields.recognitionText).toEqual('1/6');
  await expect(button('核对原请求')).toBeVisible();
  await page.context().setOffline(false);await page.reload();
  await page.getByText('演算草稿',{exact:true}).click();
  await expect(text).toHaveValue('1/5 + 1/6 = 1/3');await expect(recognized).toHaveValue(before);
  await button('核对原请求').click();
  const history=page.getByRole('region',{name:'已保存的演算版本'});
  const versions=history.getByRole('combobox',{name:'选择演算版本'});
  await expect(versions).toHaveValue('0');await expect(history.locator('polyline')).toHaveCount(3);
  await expect(button('把此版文字放入提问')).toHaveCount(0);
  const original=await saved();
  expect(original.answers).toHaveLength(0);expect(original).not.toHaveProperty('scratchVersions');
  const wrong=(classroomAnswerKey(first.id).answer+1)%first.options.length;
  await page.locator('.cl-practice-options label').nth(wrong).click();
  await button('提交答案 →').click();await expect(page.locator('.cl-answer-feedback')).toBeVisible();
  const answered=await saved();
  expect(answered.answers).toHaveLength(1);
  const feedback=history.locator('ol[aria-label="逐行反馈"] li').first();
  await button('从此版继续校对').click();await check.check();
  await button('保存并逐行复判').click();await expect(feedback).toHaveAttribute('data-status','incorrect');
  await button('从此版继续校对').click();
  await text.fill('1/6 + 1/6 = 1/3');await check.check();await button('保存并逐行复判').click();
  await expect(feedback).toHaveAttribute('data-status','correct');await expect(versions).toHaveValue('2');
  await expect(history.locator('polyline')).toHaveCount(3);
  await versions.selectOption('1');await expect(feedback).toHaveAttribute('data-status','incorrect');
  await versions.selectOption('2');await expect(feedback).toHaveAttribute('data-status','correct');
  await history.screenshot({path:evidence+'/versions.png'});
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await history.screenshot({path:evidence+'/phone.png'});
  await button('把此版文字放入提问').click();
  await expect(page.getByLabel('向课堂老师提问')).toHaveValue(/1\/6 \+ 1\/6/);
  expect(turns).toHaveLength(0);
  await button('发送课堂问题').click();
  await expect(page.locator('.cl-chat-turn[data-role=assistant]')).toHaveCount(1,{timeout:30000});
  expect(turns).toHaveLength(1);
  expect(turns[0]).toMatchObject({questionId:first.id,scratchVersionId:expect.stringMatching(/^scratch:/)});
  expect(JSON.stringify(turns[0])).not.toMatch(/strokes|recognitionText|1\/5|data:image/);
  const result=await saved();
  expect(result.answers).toEqual(answered.answers);
  expect(result.messages.at(-1).scratchVersionNumber).toBe(3);
});
