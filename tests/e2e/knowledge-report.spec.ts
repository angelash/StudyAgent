import { expect, test, type Page } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { browserEvidence } from './evidence';

const api = 'http://localhost:' + (process.env.E2E_API_PORT ?? '4107') + '/api';
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: 'wait' }); });
async function fixture(page: Page, disposition: 'dont_know' | 'skip' = 'dont_know', options?: {
  atomIds: string[]; targetAtomIds?: string[]; submitWrongNumber?: boolean;
}) {
  const hash = createHash('sha256').update(test.info().testId).digest(), address = '198.19.' + hash[0] + '.' + hash[1];
  const principal = 'report-browser-' + randomUUID() + '@local.test', credential = 'Synthetic-Report-Only-20261026';
  await page.setExtraHTTPHeaders({ 'X-Forwarded-For': address }); let token = '';
  async function call(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(api + path, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': address,
      ...(token ? { Authorization: 'Bearer ' + token } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    expect(response.ok, path + ': ' + response.status).toBe(true); return (await response.json()).data;
  }
  const actor = await call('/auth/register', { principal, credential }); token = actor.token;
  const studentId = (await call('/students', { nickname: '匿名知识点观察', grade: 4, preferredSessionMinutes: 10,
    defaultVersionMap: { math: 'common', chinese: 'common', english: 'common' } })).profile.id;
  const atomIds = options?.atomIds ?? ['core:math:average', 'atomic:math:averagecount'];
  await call('/students/' + studentId + '/learning-scope', { subject: 'math', grade: 4, term: 'upper', textbookVolumeId: null,
    textbookVersion: '合成已学知识范围', learnedAtomIds: atomIds, currentAtomId: atomIds[0], minutesPerSession: 10,
    progressMode: 'knowledge', selectedLessonIds: [] }, 'PUT');
  const session = await call('/diagnostics/sessions', { studentId, subject: 'math', intent: 'baseline', targetAtomIds: options?.targetAtomIds ?? atomIds,
    includePrerequisites: false, adaptive: false, maxItems: 8 });
  let submitted = false;
  for (const item of session.items) {
    const base = '/diagnostics/sessions/' + session.id, attempt = { itemId: item.id, disposition, elapsedMs: 1000 };
    if (options?.submitWrongNumber && !submitted) {
      const { payload } = await call(base + '/items/' + item.id);
      if (payload.answerSchema.mode === 'numeric_blank') {
        await call(base + '/responses', { ...attempt, disposition: 'answered', answer: '0' });
        submitted = true; continue;
      }
    }
    await call(base + '/responses', attempt);
  }
  if (options?.submitWrongNumber) expect(submitted).toBe(true);
  const report = await call('/diagnostics/sessions/' + session.id + '/complete', {});
  await page.goto('/parent/login'); await page.getByLabel('登录账号').fill(principal); await page.getByLabel('密码').fill(credential);
  await page.getByRole('button', { name: '登录，查看学习记录 →' }).click(); await expect(page).toHaveURL(/\/studio(?:\?|$)/);
  const href = '/student/assessment?' + new URLSearchParams({ studentId, subject: 'math', session: session.id });
  await page.goto(href); await expect(page.getByRole('heading', { name: '从知识点看清下一步。' })).toBeVisible();
  return { call, report, session, studentId, atomIds, href };
}

test('knowledge report: mobile first screen shows this attempt and keyboard opens original evidence in at most two steps', async ({ page }) => {
  await page.setViewportSize({ width:390, height:844 });
  const target = 'core:math:divide2digit';
  const f = await fixture(page, 'skip', { atomIds:[target, 'foundation:math:divisiondigits'], targetAtomIds:[target], submitWrongNumber:true });
  const card = page.getByRole('region', { name:'本次结论与依据' });
  const primary = card.getByText('回看原题与评分依据', { exact:true });
  await expect(card.locator('.report-highlight-title')).toBeInViewport({ ratio:1 });
  await expect(primary).toBeInViewport({ ratio:1 });
  await expect(card).toContainText('独立作答 1 道新题，答对 0 道');
  await expect(card).toContainText('跳过 ' + (f.report.evidence.length - 1) + ' 题');
  if (!process.env.CI) await page.screenshot({ path:join(browserEvidence('knowledge-report'),'report-first-screen-390.png') });
  const wrong = f.report.evidence.find((row: any) => row.disposition === 'answered');
  const original = await f.call('/diagnostics/students/' + f.studentId + '/evidence/' + encodeURIComponent(wrong.id));
  await primary.focus();
  await page.keyboard.press('Enter');
  const direct = card.locator('.report-highlight-action');
  await expect(direct).toContainText(original.stem);
  await expect(direct).toContainText(wrong.gradingReason);
  await primary.press('Enter');
  const list = card.getByText(/本次逐题依据 ·/);
  await list.press('Enter');
  const second = card.locator('.report-highlight-links .diagnostic-evidence').nth(1);
  await second.locator('summary').first().press('Enter');
  await expect(second.getByRole('heading', { name:'孩子提交的回答' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await card.getByRole('button', { name:'查看本点复测安排' }).press('Enter');
  const plan = page.getByRole('region', { name:'本点指导与复测' });
  await expect(plan).toBeFocused();
  await expect(plan).toContainText('家长可在报告下方制定计划');
});

test('knowledge report: fourth-grade division trace links evidence, teaching and a fresh prerequisite preview', async ({ page }) => {
  const target = 'core:math:divide2digit', foundation = 'foundation:math:divisiondigits', ancestor = 'foundation:math:placevalue';
  await page.setViewportSize({ width: 390, height: 844 });
  const f = await fixture(page, 'skip', { atomIds: [target, foundation, 'foundation:math:multiplytwo'],
    targetAtomIds: [target], submitWrongNumber: true });
  const graph = page.getByRole('region', { name: '知识溯源与补学' });
  const route = '/diagnostics/sessions/' + f.session.id;
  const { version, generatedAt, ...archived } = await f.call(route + '/report');
  expect(version).toBe(1);
  expect(Number.isFinite(Date.parse(generatedAt))).toBe(true);
  expect(archived).toEqual(f.report);
  const projection = await f.call(route + '/study-trace');
  expect(projection).toMatchObject({ sessionId: f.session.id, studentId: f.studentId, subject: 'math' });
  expect((await fetch(api + route + '/study-trace')).status).toBe(401);
  const byId = new Map<string, { id: string; name: string; basis: string; prerequisiteIds: string[] }>(
    projection.nodes.map((node: any) => [node.id, node]));
  expect(byId.get(target)?.prerequisiteIds).toContain(foundation);
  expect(byId.get(foundation)?.prerequisiteIds).toContain(ancestor);
  expect(byId.get(ancestor)?.basis).toBe('curriculum');
  await expect(graph.locator('[data-graph-edge]')).not.toHaveCount(0);
  await expect(graph.getByRole('heading', { name: byId.get(target)!.name, exact: true })).toBeVisible();
  await graph.getByText('先看讲解和示例', { exact: true }).click();
  await expect(graph).toContainText('两位数作除数');
  await expect(graph.getByRole('region', { name: '回看本点作答依据' })).toBeVisible();
  await graph.getByRole('button', { name: new RegExp(byId.get(ancestor)!.name + '.*尚未测量') }).click();
  await expect(graph).toContainText('当前课程目录');
  await expect(graph).toContainText('本报告尚无这个点的独立测量证据');
  await expect(graph.getByText('两位数作除数时可以估商', { exact: false })).toHaveCount(0);
  const layerAlignment = await graph.locator('.knowledge-graph-row').evaluateAll(rows =>
    rows.every(row => new Set([...row.querySelectorAll('button')].map(button => button.offsetTop)).size === 1));
  expect(layerAlignment).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await graph.screenshot({ path: join(browserEvidence('knowledge-report'), 'division-trace-mobile.png') });
  await graph.getByRole('button', { name: new RegExp(byId.get(foundation)!.name + '.*尚未测量') }).click();
  const before = await f.call('/diagnostics/sessions?' + new URLSearchParams({ studentId: f.studentId, subject: 'math' }));
  await graph.getByRole('button', { name: /预览(?:先修核查题|本点新题)/ }).click();
  await expect(page.getByRole('region', { name: '本次评测范围与题组' })).toBeVisible();
  const blueprintId = new URL(page.url()).searchParams.get('blueprint');
  const blueprint = await f.call('/diagnostics/blueprints/' + encodeURIComponent(blueprintId!));
  expect(blueprint.blueprint.intent).toBe('verification');
  expect(blueprint.reportOrigin).toMatchObject({ sessionId: f.session.id, version, atomId: target, itemId: expect.any(String) });
  expect([...blueprint.blueprint.targetAtomIds, ...blueprint.blueprint.prerequisiteAtomIds]).toContain(foundation);
  expect(await f.call('/diagnostics/sessions?' + new URLSearchParams({ studentId: f.studentId, subject: 'math' }))).toHaveLength(before.length);
  await page.getByRole('link', { name: '返回来源报告' }).click();
  await expect(page).toHaveURL(/reportAtom=core%3Amath%3Adivide2digit/);
  const home = '/studio?' + new URLSearchParams({ view: 'home', student: f.studentId, subject: 'math' });
  await page.goto(home);
  const companion = page.getByRole('region', { name: '陪伴建议' });
  await expect(companion).toContainText(byId.get(target)!.name);
  await expect(companion).toContainText('从哪一步开始不确定');
  await companion.getByRole('link', { name: '回看原作答' }).click();
  await expect(page).toHaveURL(/reportAtom=core%3Amath%3Adivide2digit/);
  await page.goto(home.replace('subject=math', 'subject=english'));
  await expect(page.getByRole('region', { name: '下一步学习' })).toContainText('先确认学到哪里了');
  await expect(companion).toHaveCount(0);
  const check = await f.call('/diagnostics/blueprints/' + encodeURIComponent(blueprintId!) + '/start', {});
  await page.goto(f.href);
  const followUps = page.getByRole('region', { name: '后续核查' });
  await followUps.getByRole('link', { name: '继续原核查' }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('session')).toBe(check.id);
  const next = '/diagnostics/sessions/' + check.id;
  for (let index = 0; index < check.totalCount; index++) {
    const state = await f.call(next);
    const itemId = state.routing?.currentItemId ?? state.items.find((row: any) => !row.answered)?.id;
    if (!itemId) break;
    await f.call(next + '/responses', { itemId, disposition: 'skip', elapsedMs: 1000 });
  }
  await f.call(next + '/complete', {});
  await page.goto(f.href);
  await followUps.getByRole('link', { name: '查看核查结果' }).click();
  await expect(page.getByRole('region', { name: '原报告与本次核查对照' })).toContainText('暂不比较');
  await page.getByRole('link', { name: '回看来源报告原题' }).click();
  await expect(page.getByRole('heading', { name: '已定位到当时讨论的题目。' })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('item')).toBe(blueprint.reportOrigin.itemId);
  await page.getByRole('button', { name: '回到本组报告与原作答' }).click();
  await expect(page.locator('.studio-report-history details[open]')).toContainText('版本 1');
  expect(await f.call(route + '/report')).toEqual({ ...archived, version, generatedAt });
  await page.goto('/studio/profiles?' + new URLSearchParams({ studentId: f.studentId, subject: 'math' }));
  await expect(page.getByRole('region', { name: '课程目标（估计）' })).toBeVisible();
  await expect(page.getByRole('region', { name: '正式测量' })).toContainText(byId.get(target)!.name);
  await expect(page.getByRole('region', { name: '复测计划' })).toContainText('尚未安排复测');
  await page.getByRole('combobox', { name: '记录学科' }).selectOption('english');
  await expect(page.getByRole('region', { name: '正式测量' })).toContainText('暂无正式测量证据');
  await expect(page.getByRole('region', { name: '正式测量' })).not.toContainText(byId.get(target)!.name);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

test('knowledge report: assessment graph connects scope targets and keeps node selection on resize and reload', async ({ page }) => {
  const target = 'core:math:divide2digit', base = 'foundation:math:divisiondigits';
  const f = await fixture(page, 'skip', { atomIds: [target, base] });
  const overview = page.getByRole('region', { name: '本组知识图谱' });
  const link = overview.locator('path[data-graph-edge]');
  const node = overview.locator('button[data-graph-node="' + base + '"]');
  await expect(overview.getByRole('button')).toHaveCount(2);
  await expect(link).toHaveCount(1);
  await expect(link).toHaveAttribute('d', /^M \d/);
  const desktopPath = await link.getAttribute('d');
  await node.press('Enter');
  await expect(node).toHaveAttribute('aria-pressed', 'true');
  await expect(node).toContainText('尚未测量');
  await expect(page).toHaveURL(/reportAtom=foundation%3Amath%3Adivisiondigits/);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => link.getAttribute('d')).not.toEqual(desktopPath);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.reload();
  await expect(node).toHaveAttribute('aria-pressed', 'true');
  await expect(link).toHaveCount(1);
  await overview.screenshot({ path: join(browserEvidence('knowledge-report'), 'assessment-graph-mobile.png') });
  const snapshots = await f.call('/diagnostics/sessions?' + new URLSearchParams({ studentId: f.studentId, subject: 'math' }));
  expect(snapshots).toHaveLength(1);
});

test('knowledge report: the actual frozen goals, original estimates and self-reports stay together when selecting a point', async ({ page }) => {
  let analysisReads = 0;
  page.on('request', request => { if (new URL(request.url()).pathname.endsWith('/analysis-status')) analysisReads++; });
  await page.setViewportSize({ width: 1440, height: 1000 }); const f = await fixture(page);
  const directory = browserEvidence('knowledge-report');
  writeFileSync(join(directory, 'actual-report-original.json'), JSON.stringify(f.report, null, 2) + '\n');
  await page.screenshot({ path: join(directory, 'report-current.png'), fullPage: true });
  const workspace = page.getByRole('region', { name: '知识点工作区' }); await expect(workspace).toBeVisible();
  for (const atomId of f.atomIds) {
    const estimate = f.report.estimates.find((row: any) => row.atomId === atomId), definition = f.report.definitionContext.atoms.find((row: any) => row.id === atomId);
    await workspace.getByRole('button', { name: '查看知识点：' + estimate.atomName, exact: true }).click();
    await expect(workspace.getByRole('heading', { name: estimate.atomName, exact: true, level: 3 })).toBeVisible();
    await expect(workspace).toContainText(definition.objective); await expect(workspace).toContainText(definition.successCriterion);
    expect(estimate).toMatchObject({ mastery: null, lower: null, upper: null, status: 'unknown', scoredCount: 0, independentFamilies: 0, algorithmVersion: 'rule-estimate-v4' });
    const quantification = workspace.getByRole('region', { name: '本点量化与未知项' });
    await expect(quantification).toContainText('尚未形成有效估计');
    await expect(quantification).toContainText('不计入能力估计或独立样本');
    await expect(quantification.getByRole('img')).toHaveCount(0);
    await expect(workspace.getByRole('region', { name: '本点量化与未知项' })).toContainText('仍需真实间隔复测');
    await expect(workspace.getByRole('region', { name: '本点表面表现' })).toContainText('选择暂时不会');
    expect(new URL(page.url()).searchParams.get('reportAtom')).toBe(atomId);
  }
  const countBefore = (await f.call('/diagnostics/sessions?' + new URLSearchParams({ studentId: f.studentId, subject: 'math' }))).length;
  expect(analysisReads).toBeLessThanOrEqual(6);
  await workspace.getByRole('button', { name: '做一组题验证原因 ↗', exact: true }).click();
  await expect(page.getByRole('region', { name: '本次评测范围与题组' })).toBeVisible();
  expect((await f.call('/diagnostics/sessions?' + new URLSearchParams({ studentId: f.studentId, subject: 'math' }))).length).toBe(countBefore);
});

test('knowledge report: skipped evidence stays unknown and a point survives reload, back and forward', async ({ page }) => {
  const f = await fixture(page, 'skip'), workspace = page.getByRole('region', { name: '知识点工作区' });
  const first = f.report.estimates.find((row: any) => row.atomId === f.atomIds[0]), second = f.report.estimates.find((row: any) => row.atomId === f.atomIds[1]);
  await workspace.getByRole('button', { name: '查看知识点：' + first.atomName, exact: true }).click();
  await expect(workspace.getByRole('region', { name: '本点量化与未知项' })).toContainText('尚未形成有效估计');
  await expect(workspace.getByRole('region', { name: '本点量化与未知项' }).getByText('0%', { exact: true })).toHaveCount(0);
  await workspace.getByRole('button', { name: '查看知识点：' + second.atomName, exact: true }).click();
  await page.goBack(); await expect(workspace.getByRole('heading', { name: first.atomName, exact: true, level: 3 })).toBeVisible();
  await page.goForward(); await expect(workspace.getByRole('heading', { name: second.atomName, exact: true, level: 3 })).toBeVisible();
  await page.reload(); await expect(workspace.getByRole('heading', { name: second.atomName, exact: true, level: 3 })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('reportAtom')).toBe(f.atomIds[1]);
  await workspace.getByRole('searchbox', { name: '查找知识点' }).fill('不存在的合成目标');
  await expect(workspace).toContainText('没有匹配的知识点'); await expect(workspace.getByRole('heading', { name: second.atomName, exact: true, level: 3 })).toBeVisible();
  await workspace.getByRole('button', { name: '清空搜索', exact: true }).click();
  await page.screenshot({ path: join(browserEvidence('knowledge-report'), 'report-first-workspace.png'), fullPage: true });
});

async function guidance(f: Awaited<ReturnType<typeof fixture>>) {
  return f.call('/diagnostics/students/' + f.studentId + '/plans', { baselineSessionId: f.session.id,
    minutesPerDay: 10, useAi: false, expectedReportVersion: f.report.version ?? 1, requestKey: randomUUID() });
}

test('knowledge report: an older matching plan is found behind a newer unrelated report and opens its durable plan route', async ({ page }) => {
  const f = await fixture(page), original = await guidance(f);
  const other = await f.call('/diagnostics/sessions', { studentId: f.studentId, subject: 'math', intent: 'baseline',
    targetAtomIds: [f.atomIds[0]], includePrerequisites: false, adaptive: false, maxItems: 3 });
  for (const item of other.items) await f.call('/diagnostics/sessions/' + other.id + '/responses', { itemId: item.id, disposition: 'skip', elapsedMs: 1000 });
  const otherReport = await f.call('/diagnostics/sessions/' + other.id + '/complete', {});
  const newer = await f.call('/diagnostics/students/' + f.studentId + '/plans', { baselineSessionId: other.id,
    minutesPerDay: 10, useAi: false, expectedReportVersion: otherReport.version ?? 1, requestKey: randomUUID() });
  expect(newer.id).not.toBe(original.id); await page.reload();
  const workspace = page.getByRole('region', { name: '知识点工作区' }), target = f.report.estimates.find((row: any) => row.atomId === original.actions[0].atomId);
  await workspace.getByRole('button', { name: '查看知识点：' + target.atomName, exact: true }).click();
  const path = workspace.getByRole('region', { name: '本点指导与复测' }); await expect(path).toHaveAttribute('data-plan-id', original.id);
  await expect(path).toContainText(original.actions[0].successCriterion);
  await path.getByRole('button', { name: '查看指导与复测 ↗', exact: true }).click();
  await expect(page).toHaveURL(new RegExp('planId=' + original.id)); await expect(page.getByRole('button', { name: '确认并开始计划', exact: true })).toBeVisible();
  await page.reload(); await expect(page.getByRole('button', { name: '确认并开始计划', exact: true })).toBeVisible();
  await page.goBack(); await expect(workspace.getByRole('heading', { name: target.atomName, exact: true, level: 3 })).toBeVisible();
});

test('knowledge report: failed plan reads remain unknown until explicit retry returns the actual matching plan', async ({ page }) => {
  const f = await fixture(page), plan = await guidance(f); let fail = true;
  await page.route('**/api/diagnostics/students/*/plans?*', route => fail ? route.fulfill({ status: 503, json: { error: { message: 'Synthetic plan read failure' } } }) : route.continue());
  await page.reload(); const path = page.getByRole('region', { name: '本点指导与复测' });
  await expect(path).toContainText('还不能判断是否已有对应计划');
  await expect(path.getByText(/这份报告尚无对应的指导计划/)).toHaveCount(0);
  fail = false; await path.getByRole('button', { name: '重新读取指导安排', exact: true }).click();
  await expect(path).toHaveAttribute('data-plan-id', plan.id); await expect(path.getByRole('button', { name: '查看指导与复测 ↗', exact: true })).toBeVisible();
});

test('knowledge report: a controlled missing plan hides its stale actions while the report remains readable and retry can recover', async ({ page }) => {
  const f = await fixture(page), plan = await guidance(f); let unavailable = true;
  await page.route('**/api/diagnostics/plans/*/reviews', route => unavailable ? route.fulfill({ status: 404, json: { error: { message: 'Synthetic missing plan' } } }) : route.continue());
  await page.reload(); const path = page.getByRole('region', { name: '本点指导与复测' });
  await expect(path).toContainText('这份计划当前无法读取');
  await expect(path.getByRole('button', { name: '查看指导与复测 ↗', exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: '本点量化与未知项' })).toBeVisible();
  unavailable = false; await path.getByRole('button', { name: '重新读取指导安排', exact: true }).click();
  await expect(path).toHaveAttribute('data-plan-id', plan.id); await expect(path.getByRole('button', { name: '查看指导与复测 ↗', exact: true })).toBeVisible();
});

test('knowledge report: late proposed-plan reviews cannot erase the real schedule after activation and refresh', async ({ page }) => {
  const f = await fixture(page), plan = await guidance(f); let hold = true, blocked = 0, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/diagnostics/plans/' + plan.id + '/reviews', async route => {
    if (!hold) return route.continue(); const response = await route.fetch(); blocked++; await gate;
    if (page.isClosed() || route.request().failure()) return route.abort('aborted'); return route.fulfill({ response });
  });
  try {
    await page.reload(); await expect.poll(() => blocked).toBeGreaterThan(0);
    await f.call('/diagnostics/plans/' + plan.id, { status: 'active', expectedRevision: plan.revision ?? 1, requestKey: randomUUID() }, 'PATCH');
    const schedule = await f.call('/diagnostics/plans/' + plan.id + '/reviews');
    const first = f.report.estimates[0], expected = schedule.filter((row: any) => row.atomId === first.atomId);
    expect(expected.length).toBeGreaterThan(0); hold = false;
    const path = page.getByRole('region', { name: '本点指导与复测' }); await path.getByRole('button', { name: '刷新指导记录', exact: true }).click();
    await expect(path).toContainText('正在指导'); await expect(path.locator('.kr-review-list li')).toHaveCount(expected.length);
    release(); await page.unrouteAll({ behavior: 'wait' });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(path.locator('.kr-review-list li')).toHaveCount(expected.length);
    await page.screenshot({ path: join(browserEvidence('knowledge-report'), 'actual-active-guidance-schedule.png'), fullPage: true });
  } finally { release(); }
});

test('knowledge report: a controlled legacy definition and foreign point never create a current verification', async ({ page }) => {
  const f = await fixture(page); let starts = 0;
  await page.route('**/api/diagnostics/sessions/' + f.session.id + '/report', async route => {
    const response = await route.fetch(), payload = await response.json(); payload.data.definitionContext.origin = 'unavailable';
    await route.fulfill({ response, json: payload });
  });
  page.on('request', request => { if (request.method() === 'POST' && /\/diagnostics\/(?:blueprints|sessions)$/.test(new URL(request.url()).pathname)) starts++; });
  await page.goto(f.href + '&reportAtom=foreign-unavailable-point'); const workspace = page.getByRole('region', { name: '知识点工作区' });
  await expect(workspace).toContainText('链接中的知识点不在这份报告中');
  await expect(workspace.getByRole('region', { name: '本点冻结目标' })).toContainText('未保留可核对的目标定义');
  await expect(workspace.getByRole('button', { name: /做一组题验证原因|预览本点的独立题组/ })).toHaveCount(0);
  expect(new URL(page.url()).searchParams.has('reportAtom')).toBe(false); expect(starts).toBe(0);
});

test('knowledge report: the actual student role reads its report without management actions and grant revocation ends the private view', async ({ page }) => {
  const f = await fixture(page); await guidance(f);
  await f.call('/students/' + f.studentId + '/learning-access', { enabled: true, expectedVersion: 0, requestKey: randomUUID(), reason: '合成报告权限测试' });
  const issued = await f.call('/students/' + f.studentId + '/learning-access/codes', { expectedVersion: 1, requestKey: randomUUID() });
  await page.goto('/student/login'); await page.getByLabel('一次性学习码').fill(issued.code); await page.getByRole('button', { name: '进入我的学习 →', exact: true }).click();
  await expect(page).toHaveURL(/\/studio(?:\?|$)/); await page.goto(f.href);
  const workspace = page.getByRole('region', { name: '知识点工作区' }); await expect(workspace).toBeVisible();
  await expect(workspace.getByRole('region', { name: '知识溯源与补学' })).toBeVisible();
  await expect(workspace.getByRole('button', { name: '查看指导与复测 ↗', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /制定指导计划|确认并开始计划/ })).toHaveCount(0);
  await f.call('/students/' + f.studentId + '/learning-access', { enabled: false, expectedVersion: 1, requestKey: randomUUID(), reason: '合成报告撤权测试' });
  await workspace.getByRole('button', { name: '刷新指导记录', exact: true }).click(); await expect(workspace).toHaveCount(0);
  await expect(page).toHaveURL(/\/studio(?:\?|$)/);
});

test('knowledge report: invalidating the actual browser login session ends the private report on its next read', async ({ page }) => {
  await fixture(page); const workspace = page.getByRole('region', { name: '知识点工作区' });
  expect(await page.evaluate(async base => (await fetch(base + '/auth/logout', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, api)).toBe(201);
  await workspace.getByRole('button', { name: '刷新指导记录', exact: true }).click(); await expect(workspace).toHaveCount(0);
  await expect(page).toHaveURL(/\/studio(?:\?|$)/);
});

test('knowledge report: actual submitted short-answer expressions awaiting review do not become scored failure or a zero estimate', async ({ page }) => {
  const f = await fixture(page), atomId = 'core:chinese:evidence-explanation';
  await f.call('/students/' + f.studentId + '/learning-scope', { subject: 'chinese', grade: 4, term: 'upper', textbookVolumeId: null,
    textbookVersion: '合成已学语文范围', learnedAtomIds: [atomId], currentAtomId: atomId, minutesPerSession: 10,
    progressMode: 'knowledge', selectedLessonIds: [] }, 'PUT');
  const session = await f.call('/diagnostics/sessions', { studentId: f.studentId, subject: 'chinese', intent: 'baseline',
    targetAtomIds: [atomId], includePrerequisites: false, adaptive: false, maxItems: 6 }); let expressions = 0;
  for (const item of session.items) {
    const question = await f.call('/diagnostics/sessions/' + session.id + '/items/' + item.id);
    if (question.payload.answerSchema.mode === 'short_answer') {
      expressions++; await f.call('/diagnostics/sessions/' + session.id + '/responses', { itemId: item.id, disposition: 'answered', elapsedMs: 2000,
        answer: { questionId: question.payload.question.id, mode: 'short_answer', response: { value: '我先提出判断，再用材料中的具体事实说明依据。' } } });
    } else await f.call('/diagnostics/sessions/' + session.id + '/responses', { itemId: item.id, disposition: 'skip', elapsedMs: 1000 });
  }
  expect(expressions).toBeGreaterThan(0); const report = await f.call('/diagnostics/sessions/' + session.id + '/complete', {});
  expect(report.pendingReviewCount).toBe(expressions); expect(report.estimates[0].mastery).toBeNull();
  writeFileSync(join(browserEvidence('knowledge-report'), 'actual-pending-review-report.json'), JSON.stringify(report, null, 2) + '\n');
  await page.goto('/student/assessment?' + new URLSearchParams({ studentId: f.studentId, subject: 'chinese', session: session.id }));
  const quant = page.getByRole('region', { name: '本点量化与未知项' }), surface = page.getByRole('region', { name: '本点表面表现' });
  await expect(quant).toContainText('尚未形成有效估计'); await expect(quant.getByText('0%', { exact: true })).toHaveCount(0);
  await expect(surface).toContainText('表达待复核 ' + expressions + ' 次'); await surface.locator(':scope > details > summary').click();
  await expect(surface.getByText('表达待复核', { exact: true })).toHaveCount(expressions);
  await expect(surface.getByText('本题需要核查', { exact: true })).toHaveCount(0);
});

test('knowledge report: a controlled cause timeline remains complete and terminal versus reopened actions stay with their point', async ({ page }) => {
  const f = await fixture(page);
  await page.route('**/api/diagnostics/sessions/' + f.session.id + '/report', async route => {
    const response = await route.fetch(), payload = await response.json();
    payload.data.hypotheses = f.atomIds.map((atomId, index) => {
      const original = payload.data.hypotheses.find((row: any) => row.atomId === atomId);
      return { ...original, status: index ? 'reopened' : 'contradicted', history: Array.from({ length: 9 }, (_, position) => ({
        at: new Date(Date.UTC(2026, 9, position + 1)).toISOString(), status: position === 8 ? index ? 'reopened' : 'contradicted' : 'testing',
        reason: '合成状态展示 ' + (position + 1) + ' · 目标' + index,
      })) };
    });
    writeFileSync(join(browserEvidence('knowledge-report'), 'controlled-cause-history-projection.json'), JSON.stringify(payload.data, null, 2) + '\n');
    await route.fulfill({ response, json: payload });
  });
  await page.reload(); const workspace = page.getByRole('region', { name: '知识点工作区' }), cause = workspace.getByRole('region', { name: '本点原因与验证' });
  await expect(cause).toContainText('已有反证'); await expect(cause.getByRole('button', { name: '做一组题验证原因 ↗', exact: true })).toHaveCount(0);
  await cause.locator('summary').filter({ hasText: '这条判断怎样变化' }).click(); await expect(cause.locator('.kr-cause-history li')).toHaveCount(9);
  await expect(cause).toContainText('合成状态展示 1 · 目标0'); await expect(cause).toContainText('合成状态展示 9 · 目标0');
  const second = f.report.estimates.find((row: any) => row.atomId === f.atomIds[1]);
  await workspace.getByRole('button', { name: '查看知识点：' + second.atomName, exact: true }).click();
  await expect(cause).toContainText('需要再次核查'); await expect(cause.getByRole('button', { name: '做一组题验证原因 ↗', exact: true })).toBeEnabled();
  await expect(cause.getByText('合成状态展示 9 · 目标0', { exact: true })).toHaveCount(0);
});

for (const width of [390, 768, 1280, 1440]) test('knowledge report: complete point reading and keyboard controls fit ' + width, async ({ page }) => {
  await page.setViewportSize({ width, height: 1000 }); const f = await fixture(page), workspace = page.getByRole('region', { name: '知识点工作区' });
  const target = f.report.estimates[1], button = workspace.getByRole('button', { name: '查看知识点：' + target.atomName, exact: true });
  await button.focus(); await page.keyboard.press('Enter'); await expect(button).toHaveAttribute('aria-pressed', 'true');
  expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(workspace.getByRole('heading', { name: target.atomName, level: 3, exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  const detail = workspace.getByRole('region', { name: '本点表面表现' }); await detail.locator(':scope > details > summary').click();
  const response = f.report.evidence.find((row: any) => row.atomId === target.atomId), original = await f.call('/diagnostics/students/' + f.studentId + '/evidence/' + response.id);
  const source = detail.locator('.diagnostic-evidence').first(); await source.locator(':scope > summary').click();
  await expect(source).toContainText(original.stem); await expect(source.getByRole('heading', { name: '孩子提交的回答', exact: true })).toBeVisible();
  await page.screenshot({ path: join(browserEvidence('knowledge-report'), 'point-' + width + '.png'), fullPage: true });
});

test('knowledge report: a lost reanalysis receipt survives reload with the exact original command', async ({ page }) => {
  const f = await fixture(page); const requests: unknown[] = [];
  // Controlled compatibility projection exercises the browser protocol. Real version appends are tested through HTTP.
  await page.route('**/api/diagnostics/sessions/*/analysis-status', async route => {
    const response = await route.fetch(), payload = await response.json();
    payload.data.requiresReanalysis = requests.length < 2; payload.data.canReanalyze = true;
    payload.data.reasons = ['合成旧方法状态，仅核查浏览器原命令恢复'];
    await route.fulfill({ response, json: payload });
  });
  await page.route('**/api/diagnostics/sessions/*/reanalyze', async route => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) { await route.fetch(); await route.abort('failed'); }
    else await route.continue();
  });
  const before = await f.call('/diagnostics/sessions/' + f.session.id + '/report-history');
  await page.reload(); await page.getByRole('button', { name: '按原作答重新分析', exact: true }).click();
  await expect(page.getByRole('button', { name: '恢复原核对结果', exact: true })).toBeVisible();
  await page.reload(); await page.getByRole('button', { name: '恢复原核对结果', exact: true }).click();
  await expect.poll(() => requests.length).toBe(2); expect(requests[1]).toEqual(requests[0]);
  await expect(page.getByRole('region', { name: '重新核对报告依据' })).toHaveCount(0);
  expect(await f.call('/diagnostics/sessions/' + f.session.id + '/report-history')).toEqual(before);
});

test('knowledge report: a version conflict archives its original command before a read-only latest-report check', async ({ page }) => {
  const f = await fixture(page); let creates = 0, submitted: unknown;
  await page.route('**/api/diagnostics/sessions/*/analysis-status', async route => {
    const response = await route.fetch(), payload = await response.json(); payload.data.requiresReanalysis = true; payload.data.canReanalyze = true;
    await route.fulfill({ response, json: payload });
  });
  await page.route('**/api/diagnostics/sessions/*/reanalyze', async route => {
    creates++; submitted = route.request().postDataJSON();
    await route.fulfill({ status: 409, json: { error: { message: '合成并发版本冲突，原命令尚未执行' } } });
  });
  await page.reload(); await page.getByRole('button', { name: '按原作答重新分析', exact: true }).click();
  await page.getByRole('button', { name: '保留原操作副本，查看最新报告', exact: true }).click();
  await expect(page.getByText('本机原核对操作副本（1）', { exact: true })).toBeVisible();
  expect(creates).toBe(1);
  await page.getByText('本机原核对操作副本（1）', { exact: true }).click();
  const downloaded = page.waitForEvent('download'); await page.getByRole('button', { name: '下载原操作副本 1', exact: true }).click();
  const download = await downloaded, path = await download.path();
  const raw = JSON.parse(require('node:fs').readFileSync(path!, 'utf8'));
  expect({ requestKey: raw.requestKey, expectedReportVersion: raw.expectedReportVersion, reason: raw.reason }).toEqual(submitted);
  await page.reload(); await expect(page.getByText('本机原核对操作副本（1）', { exact: true })).toBeVisible();
  expect(creates).toBe(1);
});

test('knowledge report: unavailable command storage prevents a new mutation while preserving the report', async ({ page }) => {
  await fixture(page); let creates = 0;
  await page.addInitScript(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('studyagent.report-analysis-command.v1:')) throw new DOMException('Synthetic storage quota', 'QuotaExceededError');
      return write.call(this, key, value);
    };
  });
  await page.route('**/api/diagnostics/sessions/*/analysis-status', async route => {
    const response = await route.fetch(), payload = await response.json(); payload.data.requiresReanalysis = true; payload.data.canReanalyze = true;
    await route.fulfill({ response, json: payload });
  });
  await page.route('**/api/diagnostics/sessions/*/reanalyze', route => { creates++; return route.continue(); });
  await page.reload(); await page.getByRole('button', { name: '按原作答重新分析', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Synthetic storage quota' })).toBeVisible();
  await expect(page.getByRole('region', { name: '本点量化与未知项' })).toContainText('尚未形成有效估计');
  expect(creates).toBe(0);
});
