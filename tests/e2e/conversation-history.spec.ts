import { expect, test } from '@playwright/test';
import { syntheticFamilyHeaders } from './synthetic-family';

test('学习历史按本人、档案和学科查找对话，能读原消息并回到学习位置', async ({ page }) => {
  const headers = await syntheticFamilyHeaders(page);
  const api = 'http://localhost:' + (process.env.E2E_API_PORT ?? '4209') + '/api';
  const principal = 'history-' + crypto.randomUUID() + '@local.test', credential = 'Synthetic-' + crypto.randomUUID();
  const registration = await page.request.post(api + '/auth/register', { headers, data: { principal, credential } });
  expect(registration.status()).toBe(201);
  const actor = (await registration.json()).data;
  async function post(path: string, data: object) {
    const response = await page.request.post(api + path, { headers: { ...headers, authorization: 'Bearer ' + actor.token }, data });
    expect(response.ok(), path).toBe(true);
    return (await response.json()).data;
  }
  const { profile } = await post('/students', { nickname: '合成历史档案', grade: 3, preferredSessionMinutes: 15,
    defaultVersionMap: { math: 'common', english: 'common', chinese: 'common' } });
  for (const [subject, marker] of [[null, '本人标记'], ['math', '数学标记'], ['english', '英语标记']]) {
    const session = await post('/ai/assistant/sessions', { userRole: 'parent', studentId: subject ? profile.id : null,
      subject, pageContext: subject ? 'student_home' : 'studio' });
    await post('/qa/assistant/seed-history', { sessionId: session.id, count: 30, marker });
  }
  await page.goto('/parent/login');
  await page.getByLabel('登录账号').fill(principal);
  await page.getByLabel('密码', { exact: true }).fill(credential);
  await page.getByRole('button', { name: '登录，查看学习记录 →' }).click();
  await expect(page).toHaveURL(/\/studio(?:\?|$)/);
  const history = page.getByRole('region', { name: '已保存的对话' });
  const query = page.getByRole('searchbox', { name: '搜索学习历史' });
  const writes: string[] = [];
  page.on('request', req => {
    if (req.url().includes('/api/ai/assistant/') && req.method() === 'POST') writes.push(req.url());
  });
  for (const [scope, expected] of [['courseScope=adult', '本人标记'], ['student=' + profile.id + '&subject=english', '英语标记']]) {
    await page.goto('/studio?view=history&' + scope);
    await page.getByRole('group', { name: '历史类型' }).getByRole('button', { name: '对话', exact: true }).click();
    await query.fill('标记');
    await expect(history).toContainText('共 1 段对话');
    await history.getByRole('button', { name: new RegExp(expected) }).click();
    const transcript = history.getByRole('region', { name: '对话原文' });
    await expect(transcript.locator('[data-match=true]')).toContainText(expected);
    await transcript.getByRole('button', { name: '更早的消息' }).click();
    await expect(transcript).toContainText('匿名历史第0条');
    await expect(history).not.toContainText('数学标记');
    const href = await transcript.getByRole('link', { name: '回到相关学习位置' }).getAttribute('href');
    expect(href).toContain(scope === 'courseScope=adult' ? 'audience=independent' : 'studentId=' + profile.id + '&subject=english');
    await query.fill('数学标记');
    await expect(page.getByText('没有匹配的对话')).toBeVisible();
  }
  expect(writes).toEqual([]);
});
