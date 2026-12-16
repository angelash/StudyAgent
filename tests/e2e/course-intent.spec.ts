import { test, expect } from '@playwright/test';
import { syntheticFamilyHeaders } from './synthetic-family';
import { browserEvidence } from './evidence';

test('建课、即时提问与学校资料之间保留主题和选页，不自动提交',async({page})=>{
  test.setTimeout(90000);
  const evidence = browserEvidence('course-intent');
  const principal = 'intent-'+crypto.randomUUID()+'@local.test',credential = crypto.randomUUID()+'Aa9';
  const response = await page.request.post('/api/auth/register',{headers:await syntheticFamilyHeaders(page),data:{principal,credential}});
  expect(response.status()).toBe(201);
  const writes:string[] = [];
  page.on('request',req=>{
    const path = new URL(req.url()).pathname;
    if (req.method()==='POST' && /\/(course-craft|source-courses|turns)$/.test(path)) writes.push(path);
  });
  await page.goto('/parent/login');
  await page.getByLabel('登录账号').fill(principal);
  await page.getByLabel('密码',{exact:true}).fill(credential);
  await page.getByRole('button',{name:'登录，查看学习记录 →'}).click();
  await expect(page).toHaveURL(/\/studio/);
  await page.goto('/studio?courseScope=adult');
  const prompt = '为什么二分之一加三分之一不能等于五分之二？';
  const input = page.getByLabel('课程主题',{exact:true});
  await input.fill(prompt);
  await page.getByRole('button',{name:'单节课',exact:true}).click();
  await expect(input).toHaveValue(prompt);
  await page.getByRole('button',{name:'讲一个问题',exact:true}).click();
  await expect(page.getByLabel('想一起看看什么',{exact:true})).toHaveValue(prompt);
  await expect(page.getByRole('button',{name:'学习工具',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'主题建课',exact:true}).click();
  await expect(input).toHaveValue(prompt);
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:width===390?844:900});
    await page.getByRole('button',{name:'整门课',exact:true}).click();
    for (const button of await page.locator('.sa-craft-paths button').all()) {
      expect(await button.evaluate(node=>node.scrollWidth<=node.clientWidth && node.scrollHeight<=node.clientHeight)).toBe(true);
    }
    const submit = page.locator('.sa-composer [type=submit]');
    await submit.scrollIntoViewIfNeeded();
    const box = (await submit.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(await submit.evaluate(node=>{
      const r=node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    })).toBeTruthy();
    await page.screenshot({path:evidence+'/choice-'+width+'.png'});
  }
  await page.locator('.sa-craft-materials').click();
  const goal = page.getByRole('textbox',{name:'学习目标',exact:true});
  await expect(goal).toHaveValue(prompt);
  expect(decodeURI(page.url())).not.toContain(prompt.slice(0,8));
  await page.getByRole('button',{name:'粘贴文字',exact:true}).click();
  const dialog = page.getByRole('dialog',{name:'添加文字资料'});
  await dialog.getByLabel('资料名称').fill('分数第一讲');
  await dialog.getByLabel('原始正文').fill('把同样长的纸条分成六份，先用其中三份表示二分之一，再用两份表示三分之一，说明为什么要选择同样的计量单位。比较每一份的长度和原来纸条的总长。');
  await dialog.getByRole('button',{name:'保存文字资料',exact:true}).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('combobox',{name:'学习安排',exact:true}).selectOption({label:'考前冲刺'});
  const role = page.getByLabel('分数第一讲的用途');
  await role.selectOption({label:'课堂课件'});
  await goal.fill('复习分数的单位，解释为什么要先通分。');
  await page.getByRole('link',{name:'← 返回主题建课'}).click();
  await expect(input).toHaveValue(prompt);
  await page.locator('.sa-craft-materials').click();
  await expect(goal).toHaveValue('复习分数的单位，解释为什么要先通分。');
  await expect(role).toHaveValue('课堂课件');
  await expect(page.getByRole('combobox',{name:'学习安排',exact:true})).toHaveValue('考前冲刺');
  await expect(page.getByRole('checkbox').first()).toBeChecked();
  expect(writes).toEqual([]);
});
