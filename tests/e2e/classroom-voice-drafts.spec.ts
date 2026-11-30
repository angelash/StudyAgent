import { expect, test, type Page } from '@playwright/test';
import { browserEvidence } from './evidence';

// Chromium's fake capture device gives getUserMedia a real audio track, so MediaRecorder produces actual bytes.
test.use({ launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] }, permissions: ['microphone'] });
const apiUrl = `http://localhost:${process.env.E2E_API_PORT ?? '4107'}`, evidence = browserEvidence('classroom-voice-drafts');
let address = 0;

async function open(page: Page) {
  const id = crypto.randomUUID(), principal = 'voice-' + id + '@local.test', credential = 'Voice-' + id;
  const registration = await fetch(apiUrl + '/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.18.2.' + (++address) }, body: JSON.stringify({ principal, credential }) });
  expect(registration.status).toBe(201);
  await page.addInitScript(() => localStorage.setItem('studyagent.classroom.tour', 'done'));
  await page.goto('/parent/login'); await page.getByLabel('登录账号').fill(principal); await page.getByLabel('密码').fill(credential);
  await page.getByRole('button', { name: '登录，查看学习记录 →' }).click(); await expect(page).toHaveURL(/\/studio(?:\?|$)/);
  await page.goto('/studio/classroom?lesson=soc-1-1-1'); await expect(page.getByLabel('向课堂老师提问')).toBeVisible();
  await page.getByRole('button', { name: '下一步 ›', exact: true }).click(); await expect(page.locator('.cl-session-navigation')).toContainText('2 / 8');
  // Narration must be running before the learner speaks, so the test can see the barge-in stop it.
  if (await page.getByRole('button', { name: '继续讲解', exact: true }).isVisible()) await page.getByRole('button', { name: '继续讲解', exact: true }).click();
  await expect(page.getByRole('button', { name: '暂停讲解', exact: true })).toBeVisible();
}
const userTurns = (page: Page) => page.locator('.cl-chat-turn[data-role=user]');

test('voice: with server recognition off, browser recognition stops narration and sends the spoken question without another click', async ({ page }) => {
  test.setTimeout(90000); const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  // A stand-in for the browser recogniser: it answers with one transcript shortly after start().
  await page.addInitScript(() => {
    class FakeRecognition { lang = ''; interimResults = false; continuous = false; onresult: any = null; onerror: any = null; onend: any = null;
      start() { (window as any).__recognitionStarted = ((window as any).__recognitionStarted ?? 0) + 1;
        setTimeout(() => { this.onresult?.({ results: [[{ transcript: '浏览器听到的提问：怎样检查相同条件？' }]] }); this.onend?.(); }, 600); }
      stop() { this.onend?.(); } abort() { this.onend?.(); } }
    // Recent Chromium also has an unprefixed recogniser, which the page prefers; replace both.
    (window as any).SpeechRecognition = FakeRecognition; (window as any).webkitSpeechRecognition = FakeRecognition;
  });
  await open(page);
  await page.getByRole('button', { name: '语音提问', exact: true }).click();
  await expect(page.getByRole('button', { name: '继续讲解', exact: true })).toBeVisible();
  await expect(page.getByText('正在听你提问，讲解已暂停。')).toBeVisible();
  await expect(userTurns(page).last()).toContainText('浏览器听到的提问：怎样检查相同条件？');
  await expect(page.locator('.cl-turn-status')).toContainText('回答已保存');
  expect(await page.evaluate(() => (window as any).__recognitionStarted)).toBe(1); await expect(userTurns(page)).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('voice: with server recognition on, one recording is uploaded once and its text becomes the question', async ({ page }) => {
  test.setTimeout(90000); const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const uploads: Array<{ type: string; bytes: number; audioPart: boolean }> = [];
  await page.route('**/api/ai/speech/transcriptions/status', route => route.fulfill({ json: { data: { enabled: true, maxBytes: 2 * 1024 * 1024, maxSeconds: 60 }, error: null } }));
  await page.route('**/api/ai/speech/transcriptions', async route => {
    const body = route.request().postDataBuffer() ?? Buffer.alloc(0);
    uploads.push({ type: route.request().headers()['content-type'] ?? '', bytes: body.length, audioPart: /Content-Type: audio\//i.test(body.toString('latin1')) });
    await route.fulfill({ json: { data: { text: '录音转写的提问：为什么要比较替代解释？' }, error: null } });
  });
  await open(page);
  await page.getByRole('button', { name: '语音提问', exact: true }).click();
  await expect(page.getByRole('button', { name: '停止语音输入', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '继续讲解', exact: true })).toBeVisible();
  await expect(page.getByText(/正在录音提问，讲解已暂停/)).toBeVisible();
  await page.waitForTimeout(1500); await page.getByRole('button', { name: '停止语音输入', exact: true }).click();
  await expect(userTurns(page).last()).toContainText('录音转写的提问：为什么要比较替代解释？');
  await expect(page.locator('.cl-turn-status')).toContainText('回答已保存');
  expect(uploads).toHaveLength(1); expect(uploads[0].type).toContain('multipart/form-data'); expect(uploads[0].audioPart).toBe(true); expect(uploads[0].bytes).toBeGreaterThan(500);
  await expect(page.getByRole('button', { name: '语音提问', exact: true })).toBeVisible(); expect(errors).toEqual([]);
});

test('drafts: a running answer reveals the checked draft progressively and the saved answer replaces it', async ({ page }) => {
  test.setTimeout(90000); const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const draft = '先找出两次观察里都相同的条件，再比较不同的那一项，看看它是不是唯一的差别。';
  let reads = 0, release = false;
  // Until release, every read of the turn list reports this question as running with a longer checked draft.
  await page.route('**/api/learning/classroom/sessions/*/turns', async route => {
    if (route.request().method() !== 'GET' || release) { await route.continue(); return; }
    const response = await route.fetch(), payload = await response.json(), turns = payload.data as any[];
    const turn = [...turns].reverse().find(row => String(row.message).includes('[pause-turn-once]'));
    if (turn) { reads++; Object.assign(turn, { status: 'running', stage: 'composing', draft: draft.slice(0, Math.min(draft.length, 12 * reads)) }); }
    await route.fulfill({ status: response.status(), json: payload });
  });
  await open(page);
  await page.getByLabel('向课堂老师提问').fill('[pause-turn-once] 怎样确认是不是唯一的差别？'); await page.getByRole('button', { name: '发送课堂问题' }).click();
  const shown = page.locator('.cl-turn-draft p');
  await expect(page.locator('.cl-turn-draft')).toContainText('回答生成中，整段检查通过后保存到对话里。');
  // Sample the visible draft length every 25 ms for one second.
  const lengths = await page.evaluate(async () => {
    const samples: number[] = [];
    for (let i = 0; i < 40; i++) { samples.push(document.querySelector('.cl-turn-draft p')?.textContent?.length ?? 0); await new Promise(r => setTimeout(r, 25)); }
    return samples;
  });
  expect(new Set(lengths.filter(length => length > 0)).size, 'the draft is revealed in steps, not all at once').toBeGreaterThan(2);
  await expect(shown).toHaveText(draft, { timeout: 20000 });
  await page.screenshot({ path: evidence + '/draft-running.png', fullPage: true });
  await expect(page.locator('.cl-chat-turn[data-role=assistant]')).toHaveCount(0);
  release = true;
  await expect(page.locator('.cl-turn-status')).toContainText('回答已保存', { timeout: 30000 }); await expect(page.locator('.cl-turn-draft')).toHaveCount(0);
  await expect(page.locator('.cl-chat-turn[data-role=assistant]')).toHaveCount(1);
  await expect(page.locator('.cl-chat-turn[data-role=assistant]').last()).not.toContainText(draft);
  expect(errors).toEqual([]);
});
