import { expect, test, type Page } from '@playwright/test';
import { syntheticFamilyHeaders } from './synthetic-family';

const api = 'http://localhost:' + (process.env.E2E_API_PORT ?? '4107') + '/api';
const endpoint = '/api/ai/reply-reviews';

async function login(page: Page, principal: string, credential: string, admin = false) {
  await page.goto(admin ? '/parent/login?returnTo=%2Fadmin%2Fanalytics' : '/parent/login');
  await page.getByLabel('登录账号').fill(principal);
  await page.getByLabel('密码').fill(credential);
  await page.getByRole('button', { name: '登录，查看学习记录 →' }).click();
  await expect(page).toHaveURL(admin ? /\/admin\/analytics$/ : /\/studio(?:\?|$)/);
}

test('ordinary assistant feedback shares only the selected response, then restores or withdraws its reuse', async ({ browser, page }) => {
  test.setTimeout(120000);
  const principal = 'assistant-feedback-' + crypto.randomUUID() + '@local.test', credential = 'Own-test-' + crypto.randomUUID();
  const registered = await fetch(api + '/auth/register', { method:'POST', headers: await syntheticFamilyHeaders(page), body: JSON.stringify({ principal, credential }) });
  expect(registered.status).toBe(201);
  const token = (await registered.json()).data.token;
  await login(page, principal, credential);
  await page.goto('/studio?view=home&mode=instant&audience=independent');
  const admin = await browser.newPage({ baseURL: new URL(page.url()).origin, viewport: { width: 390, height: 844 } });
  try {
    await login(admin, process.env.E2E_ADMIN_PRINCIPAL || 'browser-admin', process.env.E2E_ADMIN_PASSWORD || 'Browser-admin-only-20261021', true);
    const panel = admin.getByRole('region', { name: '助教回答审核' });
    const log = page.getByRole('log', { name: '当前学习对话' });
    const input = page.getByLabel('想一起看看什么', { exact:true });
    for (const [index, action] of (['restore','withdraw'] as const).entries()) {
      const prompt = '请用生活中的例子说明什么是平均数。仅用于本次合成测试的代号为青柳' + index;
      await input.fill(prompt);
      await page.getByRole('button', { name:'发送学习问题' }).click();
      const message = log.locator('.assistant-message.from-assistant').nth(index);
      await expect(message).toContainText('先列出已有条件', { timeout:45000 });
      const original = await message.locator(':scope > p').first().innerText();
      await message.getByText('反馈这条回答', { exact:true }).click();
      await expect(message).toContainText('复核列表只显示这条回答、反馈类别和提交时间');
      const submit = message.getByRole('button', { name:'提交反馈并隐藏回答' });
      await expect(submit).toBeDisabled();
      const category = index ? 'privacy' : 'incorrect';
      await message.getByLabel('反馈类别').selectOption(category);
      const accepted = page.waitForResponse(response => response.url().endsWith(endpoint) && response.request().method() === 'POST');
      await submit.click();
      const response = await accepted;
      expect((await response.json()).data.status).toBe('pending');
      const body = response.request().postDataJSON();
      expect(body).toEqual({ sessionId:expect.any(String), messageId:expect.any(String), category });
      await expect(message).toContainText('等待审核');
      await expect(message).not.toContainText(original);
      await expect(message.getByRole('button')).toHaveCount(0);
      await page.reload();
      await expect(message).toContainText('等待审核');
      expect((await fetch(api + '/ai/reply-reviews', { headers: { authorization:'Bearer ' + token } })).status).toBe(403);

      const loading = admin.waitForResponse(reply => reply.url().endsWith(endpoint) && reply.request().method() === 'GET');
      await panel.getByRole('button', { name:/读取待审核回答|刷新待审核回答/ }).click();
      const rows = (await (await loading).json()).data;
      const position = rows.findIndex((row: { id: string }) => row.id === body.messageId);
      expect(position).toBeGreaterThanOrEqual(0);
      expect(rows[position]).toEqual({ id:body.messageId, category, submittedAt:expect.any(String), content:original });
      await expect(panel).not.toContainText(prompt);
      const card = panel.getByRole('article').nth(position);
      await expect(card).toContainText(original);
      await card.getByRole('button', { name:index ? '撤回回答' : '恢复回答' }).click();
      await card.getByRole('button', { name:index ? '确认撤回' : '确认恢复' }).click();
      await expect(panel).toContainText(action === 'restore' ? '已恢复这条回答' : '已撤回这条回答');
      await page.reload();
      if (index) {
        await expect(message).toContainText('管理员已撤回');
        await expect(message).not.toContainText(original);
        await expect(message.getByRole('button')).toHaveCount(0);
      } else {
        await expect(message).toContainText(original);
        await expect(message.getByRole('button', { name:'整理为笔记' })).toBeVisible();
      }
    }
  } finally { await admin.close(); }
});
