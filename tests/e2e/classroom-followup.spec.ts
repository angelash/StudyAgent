import { expect, test, type Page } from '@playwright/test';
import { syntheticFamilyHeaders } from './synthetic-family';
import { browserEvidence } from './evidence';

async function open(page: Page, practice = false) {
  const principal = 'follow-' + crypto.randomUUID() + '@local.test', credential = 'Follow-' + crypto.randomUUID();
  const registration = await page.request.post('/api/auth/register', { headers: await syntheticFamilyHeaders(page), data: { principal, credential } });
  expect(registration.status()).toBe(201);
  const { token } = (await registration.json()).data;
  await page.addInitScript(() => localStorage.setItem('studyagent.classroom.tour', 'done'));
  await page.goto('/parent/login');
  await page.getByLabel('登录账号').fill(principal);
  await page.getByLabel('密码', { exact: true }).fill(credential);
  await page.getByRole('button', { name: '登录，查看学习记录 →' }).click();
  await expect(page).toHaveURL(/\/studio(?:\?|$)/);
  await page.goto('/studio/classroom?lesson=soc-1-1-1' + (practice ? '&tab=practice' : ''));
  await expect(page.locator('.cl-room')).toBeVisible();
  await expect(page).toHaveURL(/session=/);
  const id = new URL(page.url()).searchParams.get('session');
  return async () => {
    const response = await page.request.get('/api/learning/classroom/sessions/' + id, { headers: { authorization: 'Bearer ' + token } });
    expect(response.status()).toBe(200);
    return (await response.json()).data;
  };
}

test('课堂追问保留原位置，选择可恢复，首次答错后出现迁移题，继续追问不改课堂成绩', async ({ page }) => {
  test.setTimeout(120_000);
  const evidence = browserEvidence('classroom-followup');
  const saved = await open(page);
  const input = page.getByLabel('向课堂老师提问');
  const send = page.getByRole('button', { name: '发送课堂问题' });
  await page.getByRole('button', { name: '下一步 ›', exact: true }).click();
  await expect(page.locator('.cl-session-navigation')).toContainText('2 / 8');
  await input.fill('怎样比较两个例子的条件？');
  await page.reload();
  await expect(input).toHaveValue('怎样比较两个例子的条件？');
  await send.click();
  await page.getByText('做一道随答小测', { exact: true }).click({ timeout: 30_000 });
  const check = page.getByRole('region', { name: '随答小测' }).first();
  await expect(check).toContainText('要比较两次结果，第一步应该做什么？', { timeout: 30_000 });
  await expect(check).not.toContainText('正确项');
  const message = (await saved()).messages.find((m: { role: string }) => m.role === 'assistant');
  expect(message.anchor.cursor).toBe(1);
  expect(message.quickCheck.answer).toBeUndefined();
  await page.getByRole('button', { name: /回到提问处/ }).first().click();
  await expect(page.locator('[id="board-' + message.anchor.stepId + '"]')).toBeVisible();
  const first = check.getByRole('radio', { name: '直接认定原因' });
  await first.check();
  await page.reload();
  await expect(first).toBeChecked();
  expect((await saved()).messages.at(-1).quickCheck.answer).toBeUndefined();
  await check.getByRole('button', { name: '提交小测' }).click();
  await expect(check).toContainText('再看这一步');
  await expect(check).toContainText('直接认定原因会漏掉两次条件不同的可能。');
  await expect(first).toBeDisabled();
  const transfer = page.getByRole('region', { name: '换个情境再试' });
  await expect(transfer).toContainText('比较两条路线是否省时');
  await transfer.getByRole('radio', { name: '固定出行方式与时段再比较' }).check();
  await transfer.getByRole('button', { name: '提交迁移题' }).click();
  await expect(transfer).toContainText('答对了');
  await page.screenshot({ path: evidence + '/quick-feedback.png', fullPage: true });
  await page.getByRole('button', { name: '继续追问', exact: true }).first().click();
  await input.fill('如果时段也改变了呢？');
  await page.reload();
  await expect(input).toHaveValue('如果时段也改变了呢？');
  await expect(page.locator('.cl-follow-target')).toContainText('追问');
  const request = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/turns'));
  await send.click();
  expect((await request).postDataJSON().replyToMessageId).toBe(message.id);
  await expect(page.locator('.cl-chat-turn[data-role=assistant]')).toHaveCount(2, { timeout: 30_000 });
  expect((await saved()).answers).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '对话与练习', exact: true }).click();
  await expect(transfer).toContainText('答对了');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: evidence + '/follow-mobile.png', fullPage: true });
});

test('已作答的课堂练习可关联首次错因，或请求迁移题，仍需手动发送', async ({ page }) => {
  test.setTimeout(90_000);
  const saved = await open(page, true);
  const { classroomAnswerKey } = require('../../apps/api/dist/apps/api/src/modules/learning/classroom-curriculum.js');
  const question = (await saved()).lesson.questions[0];
  const wrong = (classroomAnswerKey(question.id).answer + 1) % question.options.length;
  await page.locator('.cl-practice-options label').nth(wrong).click();
  await page.getByRole('button', { name: '提交答案 →' }).click();
  await page.getByRole('button', { name: '分析我的错因' }).click();
  const input = page.getByLabel('向课堂老师提问');
  await expect(input).toHaveValue(/分析错因/);
  const send = page.getByRole('button', { name: '发送课堂问题' });
  for (const focus of ['reason','transfer']) {
    if (focus === 'transfer') await page.getByRole('button', { name: '换一道迁移题' }).click();
    const request = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/turns'));
    await send.click();
    expect((await request).postDataJSON()).toMatchObject({ questionId: question.id, practiceFocus: focus });
    await expect(page.locator('.cl-chat-turn[data-role=assistant]')).toHaveCount(focus === 'reason' ? 1 : 2, { timeout: 30_000 });
  }
  const { answers } = await saved();
  expect(answers).toHaveLength(1);
  expect(answers[0]).toMatchObject({ questionId: question.id, correct: false });
});
