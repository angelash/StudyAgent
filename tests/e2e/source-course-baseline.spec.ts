import { test, expect, type Page } from '@playwright/test';
import { browserEvidence } from './evidence';

const api = 'http://localhost:' + (process.env.E2E_API_PORT ?? 4107) + '/api', evidence = browserEvidence('source-baseline');
let address = 0;
async function call(actor: any, method: string, path: string, body?: unknown) {
  const response = await fetch(api + path, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + actor.token }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  expect(response.ok, method + ' ' + path + ' -> ' + response.status).toBe(true); return (await response.json()).data;
}
/** A confirmed one-lesson source course, signed in as its owner. */
async function enter(page: Page) {
  const suffix = crypto.randomUUID(), principal = 'source-baseline-' + suffix + '@local.test', credential = 'Source-baseline-' + suffix;
  const response = await fetch(api + '/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.18.37.' + (++address) }, body: JSON.stringify({ principal, credential }) });
  expect(response.status).toBe(201); const actor = (await response.json()).data;
  await page.addInitScript(() => localStorage.setItem('studyagent.classroom.tour', 'done'));
  await page.goto('/parent/login'); await page.getByLabel('登录账号').fill(principal); await page.getByLabel('密码').fill(credential);
  await page.getByRole('button', { name: '登录，查看学习记录 →' }).click(); await expect(page).toHaveURL(/\/studio(?:\?|$)/);
  const source = await call(actor, 'POST', '/learning/source-courses/materials/text', { title: '短测合成原文', sections: ['匿名阅览室在两个周末有排队，工作日有空位；没有记录晚间，也不知道当天是否有活动。比较时应保持其他条件相同，不把一次观察当作唯一原因。'], requestKey: crypto.randomUUID() });
  const draft = await call(actor, 'POST', '/learning/source-courses', { title: '合成资料开课前短测 ' + suffix, goal: '保留来源和适用条件，比较替代解释。[one-lesson]', language: 'zh-CN', minutesPerSession: 15,
    modelId: 'deepseek-v4-flash', selections: [{ materialId: source.material.id, version: source.version, pages: [1] }], requestKey: crypto.randomUUID() });
  let row: any; await expect.poll(async () => { row = await call(actor, 'GET', '/learning/source-courses/' + draft.id); return row.status; }, { timeout: 30000 }).toBe('ready');
  row = await call(actor, 'POST', '/learning/source-courses/' + row.id + '/confirm', { expectedRevision: row.revision, fingerprint: row.fingerprint, requestKey: crypto.randomUUID() });
  return { actor, row };
}

test('pre-course short test: the 摸底 tab prepares its own set, keeps the independent check apart and shows per-objective estimates', async ({ page }) => {
  test.setTimeout(150000); const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const { actor, row } = await enter(page);
  await page.goto('/studio/source-courses?panel=baseline&course=' + row.id);
  const baseline = page.getByRole('region', { name: '资料课程开课前短测', exact: true }); await expect(baseline).toContainText('还没有开课前短测');
  await baseline.getByRole('button', { name: '＋ 准备开课前短测', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '选择开课前短测的目标', exact: true }); await dialog.locator('input[type=checkbox]').check();
  await dialog.getByRole('button', { name: '预览核查范围', exact: true }).click(); await expect(dialog).toContainText('完整输入已核对');
  await expect(dialog).toContainText('题量不足时仅供观察');
  await dialog.getByRole('button', { name: '准备这份题组', exact: true }).click();
  const confirm = baseline.getByRole('button', { name: '确认用于练习', exact: true });
  await expect.poll(async () => baseline.textContent(), { timeout: 30000 }).toContain('待确认用于练习');
  if (!await confirm.isVisible()) await baseline.locator('summary').filter({ hasText: '管理题组候选与版本' }).click();
  await confirm.click(); const publish = page.getByRole('dialog', { name: '将题组用于练习', exact: true });
  await publish.getByLabel('同意将这份待审核题组用于练习').check(); await publish.getByRole('button', { name: '确认用于练习', exact: true }).click();
  const checks = await call(actor, 'GET', '/learning/source-courses/' + row.id + '/checks');
  expect(checks).toHaveLength(1); expect(checks[0]).toMatchObject({ purpose: 'baseline', status: 'published', publication: { current: true } });
  await page.screenshot({ path: evidence + '/short-test-ready.png', fullPage: true });

  await baseline.getByRole('link', { name: '开始开课前短测 →', exact: true }).click();
  await expect(page.getByRole('region', { name: '课堂练习题目', exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('returnPanel')).toBe('baseline');
  await page.locator('.cl-practice-options label').nth(0).click(); await page.getByRole('button', { name: 'Check →', exact: true }).click();
  await expect(page.locator('.cl-answer-feedback')).toBeVisible();

  await page.goto('/studio/source-courses?panel=baseline&course=' + row.id);
  const results = page.getByRole('region', { name: '开课前短测结果', exact: true });
  await expect(results.locator('li')).toHaveCount(1); await expect(results).toContainText('证据不足'); await expect(results).toContainText('已答 1/');
  await expect(page.getByRole('region', { name: '资料课程开课前短测', exact: true })).toContainText('开课前短测 · 已作答 1/');
  await page.screenshot({ path: evidence + '/short-test-results.png', fullPage: true });
  await page.goto('/studio/source-courses?panel=checks&course=' + row.id);
  await expect(page.getByRole('region', { name: '资料课程独立核查', exact: true })).toContainText('尚未设置独立核查');
  expect(errors).toEqual([]);
});
