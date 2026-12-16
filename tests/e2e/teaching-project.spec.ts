import { expect, test, type Page, type Request } from '@playwright/test';
import { syntheticFamilyHeaders } from './synthetic-family';

const project = 'teaching-portal-project', name = '小九工作台 · StudyAgent 项目';
const topic = '用一天中影长的变化理解观察与推断';
const pairCode = '01'.repeat(16);
const picker = (page: Page) => page.getByRole('combobox', { name: '选择大模型', exact: true });

// Use an isolated account and intercept every model-bound write. No desktop grants or projects are touched.
async function open(page: Page) {
  const headers = await syntheticFamilyHeaders(page);
  const principal = 'teaching-' + crypto.randomUUID() + '@local.test', credential = 'Model-' + crypto.randomUUID();
  const registration = await page.request.post('/api/auth/register', { headers, data: { principal, credential } });
  expect(registration.status()).toBe(201);
  const owner: string = (await registration.json()).data.user.id;
  const state = { teachingPortalProject: 'unpaired', pairCode, paired: false, models: [],
    desktopCatalog: { at: Date.now(), models: [{ id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', available: true }] } };
  await page.route('**/api/ai/assistant/connections', route => route.fulfill({ json: { data: state } }));
  await page.addInitScript(() => localStorage.setItem('studyagent.classroom.tour', 'done'));
  await page.goto('/parent/login');
  await page.getByLabel('登录账号').fill(principal);
  await page.getByLabel('密码', { exact: true }).fill(credential);
  await page.getByRole('button', { name: '登录，查看学习记录 →', exact: true }).click();
  await expect(page).toHaveURL(/\/studio(?:\?|$)/);
  const grants: string[] = [];
  const receipt = { approve: false };
  page.on('dialog', async dialog => {
    grants.push(dialog.message());
    if (receipt.approve) await dialog.accept(); else await dialog.dismiss();
  });
  function verify(request: Request) {
    expect(request.headers()['x-study-actor']).toBe(owner);
    expect(request.headers()['x-study-teaching']).toBe('confirm-project');
  }
  return { state, grants, receipt, verify, owner };
}

test('小九教学授权：主题建课逐步确认，原键找回，切换模型不改变原任务授权', async ({ page }) => {
  const { state, grants, receipt, verify, owner } = await open(page);
  const posts: Request[] = [];
  let status = 'awaiting_answers';
  const response = () => ({
    id: 'project-craft', prompt: topic, studentId: null, subject: null, modelId: project, modelName: name, status,
    revision: posts.length, courseId: null, questions: [], answers: null, sourceMode: 'topic',
    sources: [{ kind: 'user_topic', url: null, retrievedAt: null, title: '用户学习主题', content: topic }],
    ...(status === 'awaiting_blueprint' ? { blueprint: { title: topic, overview: '观察并记录影长', lessons: [], fingerprint: 'fixture' } } : {}),
  });
  await page.route('**/api/learning/course-craft**', route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (req.method() === 'GET') return route.fulfill({ json: { data: path.endsWith('course-craft') ? [] : response() } });
    posts.push(req);
    if (posts.length === 1) return route.abort('connectionreset');
    if (path.endsWith('/answers')) status = 'awaiting_blueprint';
    if (path.endsWith('/outline')) status = 'failed';
    if (path.endsWith('/retry')) status = 'cancelled';
    return route.fulfill({ status: 201, json: { data: response() } });
  });
  await page.goto('/studio?courseScope=adult');
  const panel = page.locator('.teaching-connection');
  await panel.locator('summary').click();
  await expect(panel).toContainText('npm run ai:bind -- ' + pairCode + ' --portal-teaching');
  await expect(picker(page).locator('option[value="' + project + '"]')).toHaveCount(0);
  state.teachingPortalProject = 'ready';
  await panel.getByRole('button', { name: '刷新教学连接' }).click();
  await expect(panel).toContainText('已连接 · 使用 StudyAgent 项目');
  await expect(picker(page)).toHaveValue(project);
  await page.getByRole('combobox', { name: /小九项目模型/ }).selectOption('gpt-6.3-astra');
  const start = page.locator('.sa-composer').getByRole('button', { name: '创建课程', exact: true });
  await page.getByLabel('课程主题', { exact: true }).fill(topic);
  const onlyTopic = page.getByRole('radio', { name: /仅用我的主题/ });
  await expect(onlyTopic).toBeChecked();
  await page.getByRole('radio', { name: '用主题关键词联网检索公开资料' }).check();
  await start.click();
  // The model and grant are rechecked asynchronously before the confirmation dialog.
  await expect.poll(() => grants.length).toBe(1);
  expect(grants[0]).toContain('临时教学任务文件');
  expect(grants[0]).toContain('gpt-6.3-astra');
  expect(grants[0]).toContain('允许使用主题关键词联网检索公开资料');
  await expect(start).toBeEnabled();
  expect(posts).toHaveLength(0);
  await onlyTopic.check();
  receipt.approve = true;
  await start.click();
  await page.getByRole('button', { name: '用同一请求恢复' }).click();
  await expect(page.getByRole('button', { name: '开始生成课程', exact: true })).toBeVisible();
  expect(posts[0].postDataJSON()).toEqual(posts[1].postDataJSON());
  expect(posts[0].postDataJSON()).toMatchObject({ modelId: project, sourceMode: 'topic', desktopModelId: 'gpt-6.3-astra' });
  expect(grants[1]).toContain('仅用我的主题，不联网检索');
  await expect(page.locator('.sa-craft-conversation')).toContainText('未联网检索，也未核对教材');
  await picker(page).selectOption('auto');
  await page.getByRole('button', { name: '开始生成课程', exact: true }).click();
  await page.getByRole('button', { name: '我想调整课程蓝图' }).click();
  await page.getByLabel('告诉AI如何调整课程蓝图').fill('请补充一个反例');
  await page.getByRole('button', { name: '让 AI 调整蓝图' }).click();
  await page.getByRole('button', { name: '看起来不错，继续生成详情' }).click();
  await expect(page.locator('.sa-craft-conversation')).toContainText('若已更换或重新配对，请另起一个学习主题');
  await page.getByRole('button', { name: '从已保存进度重试' }).click();
  await expect(page.locator('.sa-craft-conversation')).toContainText('已停止生成');
  expect(posts.map(req => new URL(req.url()).pathname.split('/').at(-1))).toEqual(
    ['course-craft', 'course-craft', 'answers', 'outline-revision', 'outline', 'retry']);
  expect(grants).toHaveLength(7);
  posts.forEach(verify);
  expect(await page.evaluate(key => localStorage.getItem(key), 'study-agent.xiaojiu-model.' + encodeURIComponent(owner))).toBe('auto');
});

test('小九教学授权：网关拒绝时禁发，配对后可用项目，失效时不切换或重投', async ({ page }) => {
  const { state, grants } = await open(page);
  await page.route('**/api/ai/model-status', route => route.fulfill({ json: { data: {
    gateway: 'blocked', blockedModels: [], apiConfigured: false, checkedAt: new Date().toISOString(),
  } } }));
  const posts: string[] = [];
  await page.route('**/api/learning/course-craft**', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { data: [] } });
    posts.push(route.request().method());
    return route.abort();
  });
  await page.goto('/studio?courseScope=adult&mode=craft');
  const start = page.locator('.sa-composer').getByRole('button', { name: '创建课程', exact: true });
  const text = page.getByLabel('课程主题', { exact: true });
  await text.fill(topic);
  await expect(picker(page).locator('option:checked')).toContainText('授权受阻');
  await expect(start).toBeDisabled();
  state.teachingPortalProject = 'ready';
  await page.locator('.teaching-connection summary').click();
  await page.getByRole('button', { name: '刷新教学连接' }).click();
  await expect(picker(page)).toHaveValue(project);
  const pick = page.getByRole('combobox', { name: /小九项目模型/ });
  await pick.selectOption('gpt-6.3-astra');
  await expect(start).toBeEnabled();
  state.desktopCatalog.models[0].available = false;
  await start.click();
  await expect(start).toBeDisabled();
  await expect(text).toHaveValue(topic);
  await expect(pick).toHaveValue('gpt-6.3-astra');
  state.teachingPortalProject = 'unpaired';
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('.teaching-connection summary')).toContainText('未配对');
  await expect(picker(page)).toHaveValue(project);
  await expect(start).toBeDisabled();
  expect(grants).toHaveLength(0);
  expect(posts).toHaveLength(0);
});

test('小九教学授权：建课结果不明时，失败和取消记录均不可重发', async ({ page }) => {
  const { state, owner } = await open(page);
  state.teachingPortalProject = 'ready';
  const posts: string[] = [];
  const rows = ['failed','cancelled'].map(status => ({
    id: 'project-' + status, prompt: topic, studentId: null, subject: null, modelId: project, modelName: name, status,
    revision: 2, courseId: null, questions: [], sources: [], answers: null, sourceMode: 'topic',
    errorCode: 'assistant_portal_uncertain', error: '旧提示：可以重试',
  }));
  await page.route('**/api/learning/course-craft**', route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (req.method() !== 'GET') { posts.push(path); return route.abort(); }
    return route.fulfill({ json: { data: rows.find(row => path.endsWith('/' + row.id)) ?? rows } });
  });
  const key = 'study.course-craft.pending:' + JSON.stringify([owner, '', null]);
  await page.evaluate(key => localStorage.setItem(key, JSON.stringify({
    path: '/learning/course-craft/project-failed/retry', body: { expectedRevision: 1, requestKey: crypto.randomUUID() },
  })), key);
  for (const row of rows) {
    await page.goto('/studio?courseScope=adult&mode=craft&craft=' + row.id);
    const record = page.getByRole('region', { name: 'AI课程生成会话' });
    await expect(record.getByRole('alert')).toContainText('请先在小九核对 StudyAgent 项目会话，不能重发同一任务');
    await expect(record).not.toContainText('旧提示');
    await expect(page.getByRole('button', { name: '从已保存进度重试' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '用同一请求恢复' })).toHaveCount(0);
    if (row.status === 'failed') await page.getByRole('button', { name: '清除待办' }).click();
    await expect(record.getByRole('button', { name: '另起一个学习主题' })).toBeEnabled();
  }
  expect(posts).toHaveLength(0);
});

test('小九教学授权：课堂提问和重试独立确认，回执不明时禁止重投，刷新恢复原项目和型号', async ({ page }) => {
  const { state, grants, receipt, verify } = await open(page);
  state.teachingPortalProject = 'ready';
  const posts: Request[] = [];
  const turn = () => ({
    id: 'project-turn', requestKey: posts[0].postDataJSON().requestKey, message: topic, modelId: project, modelName: name, status: 'failed',
    position: { stepTitle: '观察', sentenceText: '记录影长', sentenceCursor: 0 },
    task: { generation: 1, version: 1, errorCode: posts.length > 1 ? 'classroom_project_uncertain' : 'classroom_project_unavailable' },
  });
  await page.route('**/api/learning/classroom/sessions/*/turns**', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { data: posts.length ? [turn()] : [] } });
    posts.push(route.request());
    return route.fulfill({ status: 201, json: { data: turn() } });
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/studio/classroom?lesson=soc-1-1-1');
  await picker(page).selectOption(project);
  await page.getByRole('combobox', { name: /小九项目模型/ }).selectOption('gpt-6.3-astra');
  await page.getByLabel('向课堂老师提问').fill(topic);
  const send = page.getByRole('button', { name: '发送课堂问题', exact: true });
  await send.click();
  await expect.poll(() => grants.length).toBe(1);
  expect(grants[0]).toContain('当前讲解句');
  expect(posts).toHaveLength(0);
  receipt.approve = true;
  await send.click();
  const retry = page.getByRole('button', { name: '重试这次提问' });
  await retry.click();
  await expect(page.locator('.cl-turn-status')).toContainText('请先在小九核对本次提问');
  await expect(retry).toHaveCount(0);
  expect(grants).toHaveLength(3);
  expect(posts).toHaveLength(2);
  posts.forEach(verify);
  expect(posts[0].postDataJSON()).toMatchObject({ modelId: project, message: topic, desktopModelId: 'gpt-6.3-astra' });
  expect(posts[1].url()).toContain('/turns/project-turn/retry');
  await page.reload();
  await expect(picker(page).locator('option[value="' + project + '"]')).toHaveCount(1);
  await expect(picker(page)).toHaveValue(project);
  await expect(page.getByRole('combobox', { name: /小九项目模型/ })).toHaveValue('gpt-6.3-astra');
});

test('小九教学授权：关联档案只接受成人输入，项目问答不朗读、不随笔记导出', async ({ page }) => {
  const { state, grants, receipt, verify } = await open(page);
  state.teachingPortalProject = 'ready';
  const at = new Date().toISOString(), messages = [
    { id: 'visible', role: 'assistant', at, content: '保留普通课堂回答' },
    { id: 'private-1', role: 'user', at, modelId: project, content: '本人项目提问' },
    { id: 'private-2', role: 'assistant', at, modelId: project, content: '本人项目回答' },
  ];
  // The synthetic linkage exists only in this browser. The real isolated classroom remains adult-only.
  let firstQuestion = '';
  await page.route('**/api/learning/classroom/sessions', async route => {
    const response = await route.fetch(), json = await response.json();
    Object.assign(json.data, { studentId: 'fixture-child', messages, revealed: 1 });
    firstQuestion = json.data.lesson.questions[0]?.id ?? '';
    json.data.speech.available = true;
    await route.fulfill({ response, json });
  });
  const posts: Request[] = [];
  await page.route('**/api/learning/classroom/sessions/*/turns', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { data: [] } });
    posts.push(route.request());
    return route.fulfill({ status: 400, json: { error: { code: 'bad_request', message: '请缩短本次提问' } } });
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/studio/classroom?lesson=soc-1-1-1&help=1');
  const question = page.getByLabel('向课堂老师提问');
  await expect(picker(page)).toHaveValue(project);
  await expect(question).toHaveValue('');
  await expect(page.getByRole('group', { name: '调整讲法' })).toHaveCount(0);
  await question.fill(topic);
  receipt.approve = true;
  await page.getByRole('button', { name: '发送课堂问题', exact: true }).click();
  await expect(page.locator('.cl-room-notice')).toContainText('请缩短本次提问');
  await expect(question).toHaveValue(topic);
  await expect(page.getByRole('button', { name: '找回这次提问' })).toHaveCount(0);
  expect(grants[0]).toContain('仅发送你输入的本轮提问');
  expect(posts).toHaveLength(1);
  verify(posts[0]);
  expect(posts[0].postDataJSON()).toMatchObject({ message: topic, intent: 'question', modelId: project });
  const privateReply = page.locator('.cl-chat-turn').filter({ hasText: '本人项目回答' });
  await expect(privateReply.getByText('按句阅读这段回答')).toBeVisible();
  await expect(privateReply.getByText(/朗读这段回答/)).toHaveCount(0);
  await expect(page.locator('.cl-chat-turn').filter({ hasText: '保留普通课堂回答' }).getByText(/朗读这段回答/)).toBeVisible();
  await expect(page.locator('.cl-print-notes')).not.toContainText('本人项目');
  await expect(page.locator('.cl-print-notes')).toContainText('保留普通课堂回答');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出课堂笔记' }).click();
  const stream = await (await download).createReadStream();
  let markdown = '';
  for await (const chunk of stream) markdown += chunk.toString();
  expect(markdown).not.toContain('本人项目');
  expect(markdown).toContain('保留普通课堂回答');
  await page.goto('/studio/classroom?lesson=soc-5-2-1&tab=practice');
  await page.getByRole('button', { name: '练习助教', exact: true }).click();
  await picker(page).selectOption(project);
  await question.fill('如何判断哪些是观察到的事实？');
  await page.getByRole('button', { name: '发送课堂问题', exact: true }).click();
  await expect.poll(() => posts.length).toBe(2);
  expect(firstQuestion).toBeTruthy();
  expect(posts[1].postDataJSON()).toMatchObject({ questionId: firstQuestion, intent: 'question', modelId: project });
  verify(posts[1]);
});
