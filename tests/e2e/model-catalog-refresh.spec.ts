import { test, expect, type Page } from '@playwright/test';
import { syntheticFamilyHeaders } from './synthetic-family';

const model = (id: string, label: string, provider = '其他', providerKey = 'other') => ({
  id, label, catalogLabel: label, description: '', provider, providerKey, primary: false, default: false, inputModalities: ['text'],
});
const current = model('current', '新目录模型');
const next = model('additional', '扩展模型', '新增厂商');
const api = model('api-direct', '独立 API', '模型 API', 'api');
const project = 'teaching-portal-project';
const picker = (page: Page) => page.getByRole('combobox', { name: '选择大模型', exact: true });

async function setup(page: Page) {
  const state = {
    data: { defaultModel: 'initial', catalogSource: 'builtin', catalogStale: false, catalogSyncedAt: '2026-10-02T06:11:00Z',
      models: [model('initial', '初始模型', 'OpenAI', 'openai'), model('previous', '原选模型')] },
    paired: false, reads: 0, wait: Promise.resolve(),
  };
  await page.route('**/api/ai/models', async route => {
    state.reads++;
    await state.wait;
    await route.fulfill({ json: { data: state.data } });
  });
  await page.route('**/api/ai/model-status', route => route.fulfill({ json: {
    data: { gateway: 'unknown', checkedAt: null, apiConfigured: true, blockedModels: [] },
  } }));
  await page.route('**/api/ai/assistant/connections', route => route.fulfill({ json: { data: {
    pairCode: '01'.repeat(16), paired: false, plugin: 'unpaired', codex: 'unpaired', api: false, portal: 'unpaired',
    portalProject: 'disabled', teachingPortalProject: state.paired ? 'ready' : 'unpaired', models: [],
  } } }));
  const headers = await syntheticFamilyHeaders(page);
  const principal = 'catalog-' + crypto.randomUUID() + '@local.test', credential = 'Catalog-' + crypto.randomUUID();
  expect((await page.request.post('/api/auth/register', { headers, data: { principal, credential } })).status()).toBe(201);
  await page.addInitScript(() => localStorage.setItem('studyagent.classroom.tour', 'done'));
  await page.goto('/parent/login');
  await page.getByLabel('登录账号').fill(principal);
  await page.getByLabel('密码', { exact: true }).fill(credential);
  await page.getByRole('button', { name: '登录，查看学习记录 →', exact: true }).click();
  await expect(page).toHaveURL(/\/studio(?:\?|$)/);
  return state;
}

test('模型目录刷新：教学配对同步读取本机列表，缺失的原选和默认模型不会自动替换', async ({ page }) => {
  const state = await setup(page);
  await page.goto('/studio?courseScope=adult&mode=craft');
  const select = picker(page), source = page.locator('.sa-composer .xiaojiu-catalog-source');
  const start = page.locator('.sa-composer').getByRole('button', { name: '创建课程', exact: true });
  const details = page.locator('.sa-composer').getByLabel('模型文字检查说明');
  await expect(source).toHaveText('内置小九列表');
  await expect(source).toBeHidden();
  await expect(select).not.toHaveAttribute('aria-describedby');
  await details.focus();
  await details.press('Enter');
  await expect(source).toBeVisible();
  await details.press('Escape');
  await expect(source).toBeHidden();
  await expect(details).toBeFocused();
  await select.selectOption('previous');
  await page.getByLabel('课程主题', { exact: true }).fill('观察日影变化');
  await expect(start).toBeEnabled();
  const panel = page.locator('.teaching-connection');
  await panel.locator('summary').click();
  const reload = panel.getByRole('button', { name: '刷新教学连接' });
  const reads = state.reads;
  state.data = { ...state.data, catalogSource: 'xiaojiu-cache', models: [current, next, api] };
  state.paired = true;
  let resume!: () => void;
  state.wait = new Promise<void>(resolve => { resume = resolve; });
  try {
    await reload.click();
    await expect.poll(() => state.reads).toBeGreaterThan(reads);
    await expect(reload).toBeDisabled();
    await expect(source).toHaveText('正在读取模型目录…');
  } finally { resume(); }
  await expect(reload).toBeEnabled();
  await expect(source).toHaveText(/小九本机缓存 · 2 个模型 · .*读取/);
  await expect(select).toHaveValue('previous');
  await expect(select.locator('option:checked')).toContainText('原模型已不在目录');
  await expect(page.locator('.sa-composer .xiaojiu-model-warning')).toBeVisible();
  await expect(select.locator('option[value="auto"]')).toHaveJSProperty('disabled', true);
  await expect(start).toBeDisabled();
  await expect(select.locator('optgroup[label="其他"] option')).toHaveText('新目录模型');
  await expect(select.locator('optgroup[label="新增厂商"] option')).toHaveText('扩展模型');
  await page.reload();
  await expect(select).toHaveValue('previous');
  await select.selectOption('current');
  await page.getByLabel('课程主题', { exact: true }).fill('日影的位置怎样变化');
  await expect(start).toBeEnabled();
  state.data.catalogStale = true;
  await details.click();
  await page.getByRole('button', { name: '刷新服务状态' }).click();
  await expect(source).toContainText('读取失败，沿用上次目录');
  await details.click();
  await expect(source).toBeHidden();
  await expect(page.getByText('目录未更新，请刷新。')).toBeVisible();
  await expect(select).toHaveValue('current');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(select).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await select.selectOption(api.id);
  await expect(source).toHaveText('平台 API · 独立配置');
  await select.selectOption(project);
  const status = page.locator('.sa-composer .xiaojiu-model-check');
  await expect(status).toContainText('在小九项目模型中选择型号');
  const desktop = page.getByRole('combobox', { name: /小九项目模型/ });
  await expect(desktop).toHaveValue('');
  await expect(desktop.locator('option[value="current"]')).toHaveJSProperty('disabled', true);
  await expect(desktop.locator('option[value="api-direct"]')).toHaveCount(0);
  await expect(status).not.toContainText('文字检查');
  await page.reload();
  // The teaching route is remembered independently of the underlying platform selection.
  await expect(select).toHaveValue(project);
  await select.selectOption(api.id);
  await page.reload();
  await expect(select).toHaveValue(api.id);
  await expect(source).toHaveText('平台 API · 独立配置');
});

test('模型目录刷新：课堂和独立助教各自刷新配对，平台 API 保持独立', async ({ page }) => {
  const state = await setup(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/studio/classroom?lesson=soc-1-1-1');
  const select = picker(page);
  await select.selectOption('previous');
  await page.getByLabel('向课堂老师提问').fill('保留这条未发送的提问');
  await page.locator('.teaching-connection summary').click();
  state.data = { ...state.data, catalogSource: 'configured', models: [current, api] };
  await page.getByRole('button', { name: '刷新教学连接' }).click();
  const source = page.locator('.cl-input .xiaojiu-catalog-source');
  await expect(source).toContainText('小九配置文件');
  await expect(source).toBeHidden();
  await page.locator('.cl-input').getByLabel('模型文字检查说明').click();
  await expect(source).toBeVisible();
  const send = page.getByRole('button', { name: '发送课堂问题', exact: true });
  await expect(send).toBeDisabled();
  await select.selectOption('current');
  await expect(send).toBeEnabled();
  await page.goto('/studio?mode=instant&audience=independent&courseScope=adult');
  await expect(select).toHaveValue('current');
  const connections = page.getByRole('region', { name: '个人模型连接' });
  await connections.getByRole('button', { name: '模型连接', exact: true }).click();
  const reads = state.reads;
  state.data = { ...state.data, catalogSource: 'api-only', models: [api], defaultModel: api.id };
  await connections.getByRole('button', { name: '刷新状态', exact: true }).click();
  await expect.poll(() => state.reads).toBeGreaterThan(reads);
  await expect(select.locator('option:checked')).toContainText('原模型已不在目录');
  await select.selectOption(api.id);
  await page.getByLabel('模型连接说明').click();
  const info = page.locator('.sa-inline-composer-slot .xiaojiu-model-check');
  await expect(info).toContainText('仅平台 API · 独立配置');
  await expect(info).toContainText('平台 API 已配置');
  await expect(info).not.toContainText('文字检查通过');
});
