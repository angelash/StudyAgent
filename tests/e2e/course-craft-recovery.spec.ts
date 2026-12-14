import { test, expect, type Page } from '@playwright/test';
import { syntheticFamilyHeaders } from './synthetic-family';

async function openCraft(page: Page) {
  const headers = await syntheticFamilyHeaders(page);
  const principal = 'craft-recovery-' + crypto.randomUUID() + '@local.test';
  const credential = 'Synthetic-' + crypto.randomUUID();
  const registration = await page.request.post('/api/auth/register', { headers, data: { principal, credential } });
  expect(registration.status()).toBe(201);
  const { token } = (await registration.json()).data;
  const child = await page.request.post('/api/students', {
    headers: { ...headers, authorization: 'Bearer ' + token },
    data: { nickname: '合成建课档案', grade: 3, preferredSessionMinutes: 15,
      defaultVersionMap: { math: 'common', english: 'common', chinese: 'common' } },
  });
  expect(child.status()).toBe(201);
  await page.goto('/parent/login');
  await page.getByLabel('登录账号').fill(principal);
  await page.getByLabel('密码', { exact: true }).fill(credential);
  await page.getByRole('button', { name: '登录，查看学习记录 →' }).click();
  await expect(page).toHaveURL(/\/studio(?:\?|$)/);
  await page.goto('/studio?courseScope=adult');
  await expect(page.getByLabel('课程主题')).toBeVisible();
  return (await child.json()).data.profile.id;
}

test('明确拒绝建课后可修改主题，丢失回执只重放原请求并隔离学习档案', async ({ page }) => {
  const student = await openCraft(page);
  const attempts: Array<{ prompt: string; requestKey: string; modelId: string }> = [];
  const topic = page.getByLabel('课程主题');
  const start = page.locator('.sa-craft-workspace').getByRole('button', { name: '创建课程', exact: true });
  const recover = page.getByRole('button', { name: '用同一请求恢复' });
  const result = () => ({
    ...attempts[1], id: 'craft-recovery', studentId: null, subject: null, modelName: '合成模型',
    status: 'cancelled', sources: [], questions: [], answers: null, courseId: null, revision: 1,
  });
  await page.route('**/api/learning/course-craft/craft-recovery', route => route.fulfill({ json: { data: result() } }));
  await page.route('**/api/learning/course-craft', route => {
    if (route.request().method() !== 'POST') return route.continue();
    attempts.push(route.request().postDataJSON());
    if (attempts.length === 1) return route.fulfill({ status: 503,
      json: { data: null, error: { code: 'service_unavailable', message: '请先连接模型。' } } });
    if (attempts.length === 2) return route.abort('connectionreset');
    return route.fulfill({ status: 201, json: { data: result() } });
  });
  await topic.fill('先练习记录观察');
  await start.click();
  await expect(page.getByText(/建课请求未受理/)).toBeVisible();
  await expect(topic).toHaveValue('先练习记录观察');
  await expect(recover).toHaveCount(0);
  await topic.fill('比较观察和解释');
  await start.click();
  await expect(recover).toBeVisible();
  await expect(start).toBeDisabled();
  await page.goto('/studio?student=' + encodeURIComponent(student) + '&subject=math');
  await expect(page.getByLabel('学习对象', { exact: true })).toHaveValue(student);
  await expect(topic).toHaveValue('');
  await expect(recover).toHaveCount(0);
  await page.goto('/studio?courseScope=adult');
  await expect(recover).toBeVisible();
  await expect(topic).toHaveValue('比较观察和解释');
  await topic.fill('保留下一次的编辑');
  await recover.click();
  await expect(page.getByRole('region', { name: 'AI课程生成会话' })).toContainText('比较观察和解释');
  await expect(topic).toHaveValue('保留下一次的编辑');
  await expect(recover).toHaveCount(0);
  expect(attempts).toHaveLength(3);
  expect(attempts[1].requestKey).not.toBe(attempts[0].requestKey);
  expect(attempts[2]).toEqual(attempts[1]);
});
