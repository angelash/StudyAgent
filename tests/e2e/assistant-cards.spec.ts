import { test, expect, type Page } from '@playwright/test';
import { syntheticFamilyHeaders } from './synthetic-family';
import { browserEvidence } from './evidence';

const api = 'http://localhost:' + (process.env.E2E_API_PORT ?? '4107') + '/api';
async function setup(page: Page) {
  const principal = 'cards-' + crypto.randomUUID() + '@local.test', credential = 'Cards-' + crypto.randomUUID();
  const response = await fetch(api + '/auth/register', { method:'POST', headers: await syntheticFamilyHeaders(page),
    body: JSON.stringify({ principal, credential }) });
  expect(response.status).toBe(201);
  const actor = (await response.json()).data;
  await page.goto('/parent/login');
  await page.getByLabel('登录账号').fill(principal);
  await page.getByLabel('密码').fill(credential);
  await page.getByRole('button', { name: '登录，查看学习记录 →' }).click();
  await expect(page).toHaveURL(/\/studio(?:\?|$)/);
  return async (path: string, body?: unknown, method = body ? 'POST' : 'GET') => {
    const request = await fetch(api + path, { method, headers: { 'content-type':'application/json',
      authorization: 'Bearer ' + actor.token }, body: body ? JSON.stringify(body) : undefined });
    const value = await request.json();
    expect(request.ok, JSON.stringify(value.error)).toBe(true);
    return value.data;
  };
}
const click = (page: Page, name: string) => page.getByRole('button', { name, exact:true }).click();

test('会话卡片保留原问答，丢失创建回执后复用同一请求，刷新仍可回到原解释', async ({ page }) => {
  test.setTimeout(90000);
  const call = await setup(page);
  const d = await call('/ai/assistant/lecture-context?courseId=sociology-foundations&lectureId=soc-u1-l1');
  const session = await call('/ai/assistant/sessions', { userRole:'parent', studentId:null, subject:null,
    pageContext:'classroom', contextRefType:'classroom_lecture', contextRefId:d.referenceId, contextItemId:d.lectureId });
  const base = '/ai/assistant/sessions/' + session.id;
  const context = await call(base + '/context');
  const question = '[cite-course] 请保留具体条件和反例。';
  const turn = await call(base + '/turns', { requestKey:crypto.randomUUID(), message:question,
    modelId:'deepseek-v4-flash', contextVersion:context.contextVersion });
  await expect.poll(async () => (await call(base + '/turns/' + turn.id)).status, { timeout:45000 }).toBe('completed');
  const original = (await call(base + '/messages/page')).messages.find((message: any) => message.sender === 'assistant');
  await page.goto('/studio?view=home&mode=instant&lectureCourse=sociology-foundations&lecture=soc-u1-l1&lectureVersion=' + d.fingerprint);
  const source = page.locator('[data-message-id="' + original.id + '"]');
  await source.getByRole('button', { name:'做复习卡' }).click();
  const dialog = page.getByRole('dialog', { name:'会话复习卡' });
  await expect(dialog.getByRole('heading', { name: question })).toBeVisible();
  await expect(dialog.locator('.sa-review-answer')).toHaveCount(0);
  await click(page, '翻看答案');
  await expect(dialog.locator('.sa-review-answer')).toHaveText(original.content);
  await click(page, '再想想');
  await page.route('**' + base + '/artifacts/notes', async route => {
    await route.fetch(); await route.abort();
  }, { times:1 });
  await click(page, '保存复习卡草稿');
  await expect(dialog.getByRole('alert')).toBeVisible();
  await click(page, '保存复习卡草稿');
  await dialog.getByLabel('我已核对原问题和回答').check();
  await click(page, '采用复习卡');
  await expect(dialog).toContainText('已采用这张复习卡');
  const saved = await call(base + '/artifacts/notes');
  expect(saved.items).toHaveLength(1);
  expect(saved.items[0].status).toBe('confirmed');
  await page.reload();
  await click(page, '我的复习卡');
  await dialog.getByRole('button', { name:/复习卡 · / }).first().click();
  await expect(dialog).toContainText('再想想 1');
  await page.setViewportSize({ width:390, height:844 });
  await click(page, '翻看答案');
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  if (!process.env.CI) await page.screenshot({ path: browserEvidence('assistant-cards') + '/session-390.png' });
  await click(page, '回到原解释');
  await expect(dialog).toHaveCount(0);
  await expect(source).toBeInViewport();
  await expect(page).toHaveURL(new RegExp('#assistant-message-' + original.id + '$'));
});

test('已保存学案提供提示、翻面和本机自评，回到已审核原段落', async ({ page }) => {
  test.setTimeout(60000);
  const call = await setup(page);
  const student = await call('/students', { nickname:'学案验收', grade:5, preferredSessionMinutes:15,
    defaultVersionMap:{ math:'common', chinese:'common', english:'common' } });
  const studentId = student.profile.id, atom = 'core:math:fractionadd';
  await call('/students/' + studentId + '/learning-scope?subject=math', { subject:'math', grade:5, term:'upper',
    textbookVolumeId:null, textbookVersion:'按已学知识点确认', learnedAtomIds:[atom], currentAtomId:atom,
    minutesPerSession:15, progressMode:'knowledge', selectedLessonIds:[] }, 'PUT');
  const command = { studentId, subject:'math', focusAtomIds:[atom] };
  const path = '/learning/studio/study-packs';
  const preview = await call(path + '/preview', command);
  const pack = await call(path, { ...command, fingerprint:preview.fingerprint, requestKey:crypto.randomUUID() });
  await page.goto('/studio?view=materials&tab=packs&student=' + studentId + '&subject=math');
  const deck = page.getByRole('region', { name:'翻卡复习' });
  await expect(deck).toContainText(pack.flashcards[0].prompt);
  await click(page, '看提示');
  await expect(deck).toContainText(pack.flashcards[0].hint);
  await click(page, '翻看答案');
  await expect(deck).toContainText(pack.flashcards[0].answer);
  await click(page, '再想想');
  await expect(deck).toContainText(pack.flashcards[1].prompt);
  await page.reload();
  await expect(deck).toContainText(pack.flashcards[1].prompt);
  await click(page, '只看再想想');
  await expect(deck).toContainText(pack.flashcards[0].prompt);
  await click(page, '回到原解释');
  await expect(page.getByLabel('学案原解释')).toContainText(pack.sections[0].body);
  if (!process.env.CI) await page.screenshot({ path: browserEvidence('assistant-cards') + '/pack.png' });
});
