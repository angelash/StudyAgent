import { expect, test, type Page, type Request } from '@playwright/test';
import { syntheticFamilyHeaders } from './synthetic-family';

const project = 'teaching-portal-project';
const astra = 'gpt-6.3-astra';
const topic = '怎样区分观察和推断？';

// All model requests are intercepted. Only normal classroom navigation uses the isolated server.
async function lostReceipt(page: Page) {
  const headers = await syntheticFamilyHeaders(page);
  const principal = 'receipt-' + crypto.randomUUID() + '@local.test', credential = 'Turns-' + crypto.randomUUID();
  const registration = await page.request.post('/api/auth/register', { headers, data: { principal, credential } });
  expect(registration.status()).toBe(201);
  const owner = (await registration.json()).data.user.id;
  const state = { ready: true, available: true, approve: true, saved: '', checks: 0, wait: Promise.resolve() };
  const posts: Request[] = [], grants: string[] = [];
  await page.route('**/api/ai/assistant/connections', async route => {
    state.checks++;
    await state.wait;
    return route.fulfill({ json: { data: {
      pairCode: 'ab'.repeat(16), paired: false, teachingPortalProject: state.ready ? 'ready' : 'unpaired', models: [],
      desktopCatalog: state.ready ? { at: Date.now(), models: [
        { id: astra, label: 'GPT-6.3 Astra', available: state.available },
        { id: 'fixture', label: '其他型号', available: true },
      ] } : null,
    } } });
  });
  const row = () => ({
    ...posts[0].postDataJSON(), id: 'classroom-project-receipt', status: state.saved, modelName: '小九工作台 · StudyAgent 项目',
    position: { stepTitle: '观察', sentenceCursor: 0, sentenceText: '课前准备' },
    task: { generation: 1, version: 2, errorCode: state.saved === 'failed' ? 'classroom_project_unavailable' : null },
    projectReceipt: state.saved === 'completed' ? {
      sessionRef: 'project-001', turnRef: 'turn-001', requestedModelId: astra, runtimeModelId: astra,
    } : undefined,
  });
  await page.route('**/api/learning/classroom/sessions/*/turns**', route => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill({ json: { data: state.saved ? [row()] : [] } });
    posts.push(request);
    return route.abort('connectionreset');
  });
  await page.addInitScript(() => localStorage.setItem('studyagent.classroom.tour', 'done'));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/parent/login');
  await page.getByLabel('登录账号').fill(principal);
  await page.getByLabel('密码', { exact: true }).fill(credential);
  await page.getByRole('button', { name: '登录，查看学习记录 →', exact: true }).click();
  await expect(page).toHaveURL(/\/studio(?:\?|$)/);
  page.on('dialog', async dialog => {
    grants.push(dialog.message());
    if (state.approve) await dialog.accept(); else await dialog.dismiss();
  });
  await page.goto('/studio/classroom?lesson=soc-1-1-1');
  const model = page.locator('.cl-input .sa-project-model select');
  const question = page.getByLabel('向课堂老师提问');
  const send = page.getByRole('button', { name: '发送课堂问题', exact: true });
  const recover = page.getByRole('button', { name: '找回这次提问' });
  const edit = page.getByRole('button', { name: '保留文字，修改提问' });
  await model.selectOption(astra);
  await question.fill(topic);
  await send.click();
  await expect(recover).toBeEnabled();
  expect(posts).toHaveLength(1);
  expect(posts[0].postDataJSON()).toMatchObject({ message: topic, modelId: project, desktopModelId: astra });
  expect(posts[0].headers()['x-study-actor']).toBe(owner);
  expect(posts[0].headers()['x-study-teaching']).toBe('confirm-project');
  await page.reload();
  await expect(recover).toBeEnabled();
  await expect(model).toHaveValue(astra);
  await expect(model).toBeEnabled();
  expect(posts).toHaveLength(1);
  return { state, posts, grants, model, question, send, recover, edit };
}

test('课堂刷新等候配对和目录时保留项目，不误报已下架或允许发送', async ({ page }) => {
  const { state, posts, grants, model, question, send, edit } = await lostReceipt(page);
  let release!: () => void;
  state.wait = new Promise<void>(resolve => { release = resolve; });
  try {
    await page.reload();
    const service = page.locator('.cl-input .xiaojiu-model-picker select');
    await expect(service).toHaveValue(project);
    await expect(service.locator('option:checked')).toContainText('StudyAgent 项目');
    await expect(model).toBeDisabled();
    await expect(model.locator('option:checked')).toHaveText('正在核对项目型号…');
    await expect(page.locator('.cl-input')).not.toContainText(/已下架|请刷新授权|目录暂时不可用/);
    // Clear the lost-receipt guard so only the unfinished model check prevents sending.
    await edit.click();
    await expect(question).toHaveValue(topic);
    await expect(send).toBeDisabled();
  } finally { release(); }
  await expect(model).toBeEnabled();
  await expect(model).toHaveValue(astra);
  await expect(model.locator('option:checked')).toHaveText('GPT-6.3 Astra');
  await expect(send).toBeEnabled();
  expect(posts).toHaveLength(1);
  expect(grants).toHaveLength(1);
});

test('课堂断线后编辑还原指定型号，原样重发沿用同一请求，改写后重新确认', async ({ page }) => {
  const { state, posts, grants, model, question, send, recover, edit } = await lostReceipt(page);
  await model.selectOption('fixture');
  await edit.click();
  await expect(question).toHaveValue(topic);
  await expect(model).toHaveValue(astra);
  expect(posts).toHaveLength(1);
  await send.click();
  await expect(recover).toBeEnabled();
  expect(posts).toHaveLength(2);
  expect(posts[1].postDataJSON()).toEqual(posts[0].postDataJSON());
  await edit.click();
  const rewrite = '可以用影子变化的例子解释吗？';
  await question.fill(rewrite);
  state.approve = false;
  await send.click();
  await expect.poll(() => grants.length).toBe(3);
  await expect(question).toHaveValue(rewrite);
  expect(posts).toHaveLength(2);
  state.approve = true;
  await send.click();
  await expect(recover).toBeEnabled();
  expect(posts).toHaveLength(3);
  expect(posts[2].postDataJSON()).toMatchObject({ modelId: project, desktopModelId: astra, message: rewrite });
  expect(posts[2].postDataJSON().requestKey).not.toBe(posts[0].postDataJSON().requestKey);
  for (const prompt of grants) expect(prompt).toContain(astra);
});

test('课堂找回按原型号复核，下架不批准重发，停用授权仍可读取已保存结果', async ({ page }) => {
  const { state, posts, grants, model, recover, edit, send } = await lostReceipt(page);
  await model.selectOption('fixture');
  state.available = false;
  const before = state.checks;
  await recover.click();
  await expect.poll(() => state.checks).toBeGreaterThan(before);
  await expect(recover).toBeEnabled();
  await edit.click();
  await expect(model).toHaveValue(astra);
  await expect(send).toBeDisabled();
  expect(grants).toHaveLength(1);
  expect(posts).toHaveLength(1);
  state.ready = false;
  state.saved = 'completed';
  await page.reload();
  await expect(page.locator('.cl-turn-status')).toContainText('回答已保存');
  await expect(page.locator('.cl-turn-status')).toContainText(astra);
  await expect(recover).toHaveCount(0);
  expect(grants).toHaveLength(1);
  expect(posts).toHaveLength(1);
});

test('已保存的失败插问重试前验证原型号，不能借用新选型号', async ({ page }) => {
  const { state, posts, grants, model } = await lostReceipt(page);
  state.saved = 'failed';
  await page.reload();
  await model.selectOption('fixture');
  const retry = page.getByRole('button', { name: '重试这次提问' });
  state.available = false;
  const before = state.checks;
  await retry.click();
  await expect.poll(() => state.checks).toBeGreaterThan(before);
  await expect(retry).toBeEnabled();
  expect(grants).toHaveLength(1);
  expect(posts).toHaveLength(1);
  state.available = true;
  await retry.click();
  await expect.poll(() => posts.length).toBe(2);
  expect(grants[1]).toContain(astra);
  expect(posts[1].url()).toContain('/turns/classroom-project-receipt/retry');
  expect(posts[1].headers()['x-study-teaching']).toBe('confirm-project');
});
