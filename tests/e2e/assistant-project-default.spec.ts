import { expect, test, type Page, type Request } from '@playwright/test';
import { syntheticFamilyHeaders } from './synthetic-family';

const project = 'personal-portal-project', modelId = 'gpt-6.3-astra';
const prompt = '一箱有 12 个苹果，4 人平分，每人有几个？';
const model = (id: string, label: string, providerKey = 'personal') => ({
  id, label, providerKey, catalogLabel: label, description: '', provider: '合成连接',
  primary: false, default: false, inputModalities: ['text'],
});

async function openAssistant(page: Page) {
  const headers = await syntheticFamilyHeaders(page);
  const principal = 'assistant-' + crypto.randomUUID() + '@local.test', credential = 'Model-' + crypto.randomUUID();
  const registration = await page.request.post('/api/auth/register', { headers, data: { principal, credential } });
  expect(registration.status()).toBe(201);
  const owner: string = (await registration.json()).data.user.id;
  const state = { paired: true, listed: true, confirm: false, failed: false, reads: 0 };
  const posts: Request[] = [], dialogs: string[] = [];
  // Real authenticated studio session, with every model-bound write intercepted.
  await page.route('**/api/ai/models', route => route.fulfill({ json: { data: {
    defaultModel: modelId, models: [model(modelId, 'GPT-6.3 Astra', 'openai'), model('api-test', '平台 API', 'api')],
  } } }));
  await page.route('**/api/ai/model-status', route => route.fulfill({ json: { data: {
    gateway: 'blocked', checkedAt: new Date().toISOString(), blockedModels: [], apiConfigured: true,
  } } }));
  await page.route('**/api/ai/assistant/connections', route => {
    state.reads++;
    return route.fulfill({ json: { data: {
      pairCode: '01'.repeat(16), paired: state.paired, plugin: 'offline', portal: state.paired ? 'ready' : 'unpaired',
      portalProject: state.paired ? 'ready' : 'disabled', teachingPortalProject: 'unpaired', codex: state.paired ? 'ready' : 'unpaired', api: true,
      models: [model('personal-deepseek', '个人 DeepSeek'), ...(state.paired ? [
        model('personal-codex', 'Codex'), model(project, '小九工作台 · StudyAgent 项目'),
      ] : [])],
      desktopCatalog: { at: Date.now(), models: state.listed ? [{ id: modelId, label: 'GPT-6.3 Astra', available: true }] : [] },
    } } });
  });
  await page.route('**/api/ai/assistant/sessions/*/turns', route => {
    const request = route.request();
    if (request.method() !== 'POST') return route.continue();
    posts.push(request);
    return route.fulfill({ status: 201, json: { data: {
      ...request.postDataJSON(), id: crypto.randomUUID(), status: state.failed ? 'failed' : 'completed',
      modelName: '小九工作台 · StudyAgent 项目', createdAt: new Date().toISOString(),
      task: { state: state.failed ? 'failed' : 'completed', generation: 1, version: 1 },
      projectReceipt: state.failed ? undefined : { requestedModelId: modelId, runtimeModelId: modelId, sessionRef: 'acb1cd23', turnRef: 'fe12ab56' },
    } } });
  });
  await page.goto('/parent/login');
  await page.getByLabel('登录账号').fill(principal);
  await page.getByLabel('密码', { exact: true }).fill(credential);
  await page.getByRole('button', { name: '登录，查看学习记录 →', exact: true }).click();
  await expect(page).toHaveURL(/\/studio(?:\?|$)/);
  await page.goto('/studio?mode=instant&audience=independent&courseScope=adult');
  const service = page.getByRole('combobox', { name: '选择大模型', exact: true });
  const desktop = page.getByRole('combobox', { name: /小九项目模型/ });
  const input = page.getByLabel('想一起看看什么', { exact: true });
  const send = page.getByRole('button', { name: '发送学习问题', exact: true });
  await expect(service).toHaveValue(project);
  await desktop.selectOption(modelId);
  await input.fill(prompt);
  await expect(send).toBeEnabled();
  page.on('dialog', async dialog => {
    dialogs.push(dialog.message());
    if (state.confirm) await dialog.accept(); else await dialog.dismiss();
  });
  return { state, posts, dialogs, owner, service, desktop, input, send };
}

test('独立助教优先使用小九项目，记住主动选择，刷新后不把失效项目改投其他服务', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { state, service, desktop, input, send, posts } = await openAssistant(page);
  await service.selectOption(modelId);
  await expect(send).toBeDisabled();
  await service.selectOption('api-test');
  await expect(send).toBeEnabled();
  await service.selectOption('personal-codex');
  await page.reload();
  await expect(service).toHaveValue('personal-codex');
  await expect(send).toBeEnabled();
  await service.selectOption('personal-deepseek');
  await expect(send).toBeEnabled();
  await service.selectOption(project);
  await page.reload();
  await expect(desktop).toHaveValue(modelId);
  await expect(send).toBeEnabled();
  state.paired = false;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(service.locator('option:checked')).toContainText('暂不可用');
  await expect(service).toHaveValue(project);
  await expect(send).toBeDisabled();
  await expect(input).toHaveValue(prompt);
  await expect(input).toBeEditable();
  await service.selectOption('personal-deepseek');
  await expect(send).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  expect(posts).toHaveLength(0);
});

test('独立助教发送前复核型号，逐次确认，编辑原问题恢复项目和型号并核对运行回执', async ({ page }) => {
  const { state, posts, dialogs, owner, service, desktop, input, send } = await openAssistant(page);
  state.listed = false;
  await send.click();
  await expect(page.getByText(/原选的小九型号暂不可用/)).toBeVisible();
  await expect(send).toBeDisabled();
  expect(posts).toHaveLength(0);
  expect(dialogs).toHaveLength(0);
  state.listed = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(send).toBeEnabled();
  await send.click();
  await expect.poll(() => dialogs.length).toBe(1);
  await expect(send).toBeEnabled();
  await expect(input).toHaveValue(prompt);
  expect(posts).toHaveLength(0);
  state.confirm = true;
  state.failed = true;
  await send.click();
  const edit = page.getByRole('button', { name: '作为新问题编辑' });
  await expect(edit).toBeVisible();
  await desktop.selectOption('');
  await service.selectOption('personal-codex');
  await edit.click();
  await expect(service).toHaveValue(project);
  await expect(desktop).toHaveValue(modelId);
  await expect(input).toHaveValue(prompt);
  expect(posts).toHaveLength(1);
  state.failed = false;
  await send.click();
  await expect(page.locator('.sa-project-receipt')).toContainText('实际模型 ' + modelId);
  await expect(page.locator('.sa-project-receipt')).toContainText('会话尾号 acb1cd23');
  expect(posts).toHaveLength(2);
  expect(dialogs).toHaveLength(3);
  expect(dialogs.every(text => text.includes(prompt) && text.includes(modelId))).toBe(true);
  for (const request of posts) {
    expect(request.headers()['x-study-actor']).toBe(owner);
    expect(request.headers()['x-study-project']).toBe('confirm-project');
    expect(request.postDataJSON()).toMatchObject({ modelId: project, desktopModelId: modelId, message: prompt });
  }
});
