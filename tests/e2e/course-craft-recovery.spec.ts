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
  await expect(page).toHaveURL(/courseScope=adult&craft=craft-recovery/);
});

test('本人建课链接保留范围，旧链接经确认恢复，失败任务只重试原记录', async ({ page }) => {
  const student = await openCraft(page);
  const row = {
    id: 'craft-self', prompt: '用生活场景解释平均数', studentId: null, subject: null, modelName: '合成模型', modelId: 'auto',
    status: 'failed', title: null, sources: [], questions: [], answers: null, courseId: null, revision: 3,
    errorCode: 'gateway_timeout',
  };
  const posts: string[] = [];
  await page.route('**/api/learning/course-craft**', route => {
    const request = route.request(), url = new URL(request.url());
    if (request.method() === 'POST') {
      posts.push(url.pathname);
      expect(request.postDataJSON()).toMatchObject({ expectedRevision: row.revision });
      row.status = 'cancelled';
      row.revision++;
    }
    const data = url.pathname.endsWith('/course-craft') ? (url.searchParams.get('audience') === 'self' ? [row] : []) : row;
    return route.fulfill({ json: { data } });
  });
  await page.getByRole('button', { name: '即时助教', exact: true }).click();
  await page.getByRole('button', { name: '主题建课', exact: true }).click();
  await expect(page).toHaveURL(/courseScope=adult/);
  await page.locator('.sa-craft-history summary').click();
  await page.locator('.sa-craft-history button').filter({ hasText: row.prompt }).click();
  await expect(page).toHaveURL(/courseScope=adult&craft=craft-self/);
  const copied = page.url();
  const task = page.getByRole('region', { name: 'AI课程生成会话' });
  await page.goto('/studio?student=' + encodeURIComponent(student) + '&subject=english');
  await expect(page.getByLabel('学习对象', { exact: true })).toHaveValue(student);
  await page.goto('/studio?view=home&mode=craft&craft=craft-self');
  const restore = page.getByRole('link', { name: '切回本人并打开原任务' });
  await expect(restore).toHaveAttribute('href', new URL(copied).pathname + new URL(copied).search);
  await expect(task).toHaveCount(0);
  await expect(page.getByText(row.prompt)).toHaveCount(0);
  await restore.click();
  await expect(page).toHaveURL(copied);
  await expect(task.getByRole('heading')).toHaveText(row.prompt);
  await expect(task.getByRole('status')).toHaveText('生成失败');
  await expect(task.getByRole('alert')).toContainText('未在规定时间内返回结果');
  await expect(task).not.toContainText('正在理解');
  expect(posts).toHaveLength(0);
  const retry = task.getByRole('button', { name: '从已保存进度重试' });
  await expect(retry).toBeInViewport();
  await retry.click();
  await expect(task.getByRole('status')).toHaveText('已停止生成');
  expect(posts).toEqual(['/api/learning/course-craft/craft-self/retry']);
});

test('学习档案建课链接保留学科，错误 ID 或无权读取不能提供恢复入口', async ({ page }) => {
  const student = await openCraft(page);
  const row = {
    id: 'craft-english', prompt: '梳理小学英语单词', studentId: student, subject: 'english', modelName: '合成模型',
    status: 'failed', title: '小学英语', sources: [], questions: [], answers: null, courseId: null, revision: 1,
  };
  await page.route('**/api/learning/course-craft**', route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/denied')) return route.fulfill({ status: 404,
      json: { data: null, error: { message: '这次课程生成不存在或无法访问' } } });
    const data = url.pathname.endsWith('/course-craft') ? [] : row;
    return route.fulfill({ json: { data } });
  });
  await page.goto('/studio?courseScope=adult&craft=craft-english');
  const restore = page.getByRole('link', { name: '切回原档案和学科并打开任务' });
  await expect(restore).toHaveAttribute('href', '/studio?view=home&mode=craft&student=' + encodeURIComponent(student)
    + '&subject=english&craft=craft-english');
  await restore.click();
  const task = page.getByRole('region', { name: 'AI课程生成会话' });
  await expect(task.getByRole('heading')).toHaveText(row.title);
  await page.getByRole('button', { name: '即时助教', exact: true }).click();
  await page.getByRole('button', { name: '主题建课', exact: true }).click();
  await expect(page).toHaveURL(/student=.+&subject=english&craft=craft-english/);
  await expect(task.getByRole('heading')).toHaveText(row.title);
  await task.getByRole('button', { name: '另起一个学习主题' }).click();
  await expect(page).toHaveURL(/student=.+&subject=english$/);
  for (const [id, message] of [['wrong', '生成记录与链接不一致'], ['denied', '不存在或无法访问']]) {
    await page.goto('/studio?courseScope=adult&craft=' + id);
    await expect(page.locator('.sa-craft-error')).toContainText(message);
    await expect(task).toHaveCount(0);
    await expect(restore).toHaveCount(0);
  }
});
