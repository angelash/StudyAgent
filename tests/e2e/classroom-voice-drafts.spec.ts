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

async function serverRecognition(page: Page, enabled: boolean) {
  await page.route('**/api/ai/speech/transcriptions/status', route => route.fulfill({
    json: { data: { enabled, maxBytes: 2 * 1024 * 1024, maxSeconds: 60 }, error: null },
  }));
}

test('voice: denied microphone keeps the draft, restores keyboard focus and resumes the very same narration sentence', async ({ page }) => {
  test.setTimeout(90000);
  await serverRecognition(page, true);
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('private permission message', 'NotAllowedError'); };
    const NativeAudio = window.Audio;
    (window as any).__audio = [];
    window.Audio = class extends NativeAudio { constructor(src?: string) { super(src); (window as any).__audio.push(this); } };
  });
  // Use real playback of a silent synthetic WAV so a cosmetic button change cannot stand in for pausing audio.
  const wav = Buffer.alloc(44 + 16000 * 2 * 10);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
  await page.route(/\/api\/learning\/classroom\/sessions(?:\/[^/?]+)?$/, async route => {
    const response = await route.fetch(), body = await response.json();
    if (body.data?.lesson) body.data.speech = { available: true, provider: 'minimax', defaultVoice: 'test', voices: [{ id: 'test', label: '测试音色' }] };
    await route.fulfill({ response, json: body });
  });
  await page.route('**/api/learning/classroom/sessions/*/narration/*', route => route.fulfill({ contentType: 'audio/wav', body: wav }));
  const requests: string[] = [];
  page.on('request', request => { if (request.method() === 'POST' && /\/(transcriptions|turns)$/.test(request.url())) requests.push(request.url()); });
  await open(page);
  const input = page.getByLabel('向课堂老师提问'), mic = page.getByRole('button', { name: '语音提问', exact: true });
  const resume = page.getByRole('button', { name: '继续讲解', exact: true }), draft = '还没写完的课堂问题';
  const audioPlaying = () => page.evaluate(() => (window as any).__audio.some((audio: HTMLAudioElement) => !audio.paused && audio.currentTime > 0));
  await expect.poll(audioPlaying).toBe(true);
  await input.fill(draft);
  await expect.poll(audioPlaying).toBe(false);
  await resume.press('Space');
  await expect.poll(audioPlaying).toBe(true);
  const sentence = await page.locator('.cl-subtitle').innerText();
  await expect(mic).toHaveAccessibleDescription(/自动发送/);
  await mic.press('Enter');
  await expect(page.locator('.cl-room-notice')).toContainText('没有获得麦克风权限');
  await expect(page.locator('.cl-room-notice')).not.toContainText('private permission');
  await expect(input).toBeFocused(); await expect(input).toHaveValue(draft);
  await expect.poll(audioPlaying).toBe(false);
  await resume.press('Space');
  await expect.poll(audioPlaying).toBe(true);
  await expect(page.locator('.cl-subtitle')).toHaveText(sentence);
  await expect(page.locator('.cl-session-navigation')).toContainText('2 / 8');
  await page.keyboard.press('Escape');
  await expect.poll(audioPlaying).toBe(false);
  expect(requests).toEqual([]);
  await input.fill('怎么核对这些条件？');
  await input.press('Enter');
  await expect(input).toHaveValue('怎么核对这些条件？\n');
  await input.press('Control+Enter');
  await expect(userTurns(page)).toHaveCount(1);
  await expect(userTurns(page)).toContainText('怎么核对这些条件？');
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatch(/\/turns$/);
});

test('voice: Escape during microphone permission discards the late grant and stops the track', async ({ page }) => {
  await serverRecognition(page, true);
  await page.addInitScript(() => {
    const host = window as any;
    navigator.mediaDevices.getUserMedia = () => new Promise(resolve => {
      host.__grant = () => resolve({ getTracks: () => [{ stop() { host.__stopped = true; } }] } as unknown as MediaStream);
    });
  });
  const uploads: string[] = [];
  page.on('request', request => { if (request.method() === 'POST' && /\/(transcriptions|turns)$/.test(request.url())) uploads.push(request.url()); });
  await open(page);
  await page.getByRole('button', { name: '语音提问', exact: true }).press('Enter');
  await expect(page.locator('.cl-room-notice')).toContainText('正在等待麦克风权限');
  await page.keyboard.press('Escape');
  await expect(page.locator('.cl-room-notice')).toContainText('语音提问已取消');
  await page.evaluate(() => (window as any).__grant());
  await expect.poll(() => page.evaluate(() => (window as any).__stopped)).toBe(true);
  await expect(page.getByRole('button', { name: '语音提问', exact: true })).toBeVisible();
  await expect(userTurns(page)).toHaveCount(0); expect(uploads).toEqual([]);
});

test('voice: browser refusal and a late result after resuming never send a question', async ({ page }) => {
  await serverRecognition(page, false);
  await page.addInitScript(() => {
    const host = window as any;
    class Recognition {
      onresult: any; onerror: any; onend: any;
      start() {
        if (!host.__denied) { host.__denied = true; this.onerror?.({ error: 'not-allowed' }); this.onend?.(); return; }
        host.__late = () => this.onresult?.({ results: [[{ transcript: '已经取消的提问' }]] });
      }
      abort() { this.onend?.(); host.__late?.(); }
    }
    host.SpeechRecognition = host.webkitSpeechRecognition = Recognition;
  });
  const turns: string[] = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/turns')) turns.push(request.url()); });
  await open(page);
  const mic = page.getByRole('button', { name: '语音提问', exact: true });
  await mic.press('Enter');
  await expect(page.getByLabel('向课堂老师提问')).toBeFocused();
  await expect(page.locator('.cl-room-notice')).toContainText('没有获得麦克风权限');
  await mic.press('Space');
  await expect(page.getByText('正在听你提问，讲解已暂停。')).toBeVisible();
  await page.getByRole('button', { name: '继续讲解', exact: true }).press('Enter');
  await expect(page.getByRole('button', { name: '暂停讲解', exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).__late());
  await expect(page.getByLabel('向课堂老师提问')).toHaveValue('');
  await expect(userTurns(page)).toHaveCount(0); expect(turns).toEqual([]);
});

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
