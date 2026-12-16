import {test,expect} from '@playwright/test';
import {syntheticFamilyHeaders} from './synthetic-family';
import {browserEvidence} from './evidence';

test('已讲时间线按原句插入问答，回看不会改断点或重送课堂消息', async({page})=>{
  test.setTimeout(90000);
  const principal='replay-'+crypto.randomUUID()+'@local.test',credential='Replay-'+crypto.randomUUID();
  const registration = await page.request.post('/api/auth/register',{headers:await syntheticFamilyHeaders(page),data:{principal,credential}});
  expect(registration.status()).toBe(201);
  await page.addInitScript(()=>localStorage.setItem('studyagent.classroom.tour','done'));
  await page.goto('/parent/login');
  await page.getByLabel('登录账号').fill(principal);
  await page.getByLabel('密码',{exact:true}).fill(credential);
  await page.getByRole('button',{name:'登录，查看学习记录 →'}).click();
  await expect(page).toHaveURL(/\/studio/);
  await page.goto('/studio/classroom?lesson=soc-1-1-1');
  const next = page.getByRole('button',{name:'下一步 ›',exact:true});
  await next.click();
  await expect(page.locator('.cl-session-navigation')).toContainText('2 / 8');
  const prompt = '怎样比较两个例子的条件？';
  await page.getByLabel('向课堂老师提问').fill(prompt);
  await page.getByRole('button',{name:'发送课堂问题'}).click();
  await expect(page.locator('.cl-turn-status')).toContainText('回答已保存');
  await next.click();
  await expect(page.locator('.cl-session-navigation')).toContainText('3 / 8');
  await page.reload();
  await expect(page.locator('.cl-chat-turn[data-role=user]')).toContainText(prompt);
  const sequence = await page.locator('.cl-history .cl-chat-turn,.cl-history .cl-teacher-turn')
    .evaluateAll(articles=>articles.map(a=>a.getAttribute('data-role')||'line'));
  expect(sequence.join(',')).toContain('line,user,assistant,line');
  const before = await page.locator('.cl-subtitle').innerText();
  const writes:string[]=[];
  page.on('request',request=>{
    if (request.method()!=='GET' && request.url().includes('/classroom/sessions/')) writes.push(request.method());
  });
  await page.getByRole('button',{name:'回放已讲内容'}).click();
  const viewer = page.getByRole('dialog',{name:'课堂回放'});
  const bar = viewer.getByRole('slider',{name:'课堂时间线'});
  await bar.press('Home');
  await expect(bar).toHaveValue('0');
  await expect(viewer.getByText('本节课导航')).toBeVisible();
  const last = Number(await bar.getAttribute('max'));
  for (let i=0;i<=last;i++) {
    if (await viewer.getByText(prompt,{exact:true}).count()) break;
    await bar.press('ArrowRight');
  }
  await expect(viewer.getByText(prompt,{exact:true})).toBeVisible();
  await bar.press('ArrowRight');
  await expect(viewer).toContainText('老师的回答');
  await page.setViewportSize({width:390,height:844});
  await expect(viewer).toBeInViewport();
  expect(await viewer.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBeTruthy();
  await page.screenshot({path:browserEvidence('classroom-replay')+'/mobile.png'});
  await viewer.getByRole('button',{name:'回到原句'}).click();
  await expect(viewer).not.toBeVisible();
  await expect(page.locator('.cl-subtitle')).toHaveText(before);
  await expect(page.locator('.cl-session-navigation')).toContainText('3 / 8');
  expect(writes).toEqual([]);
});
