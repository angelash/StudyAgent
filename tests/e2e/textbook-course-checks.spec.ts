import { expect, test, type Page } from '@playwright/test';
import { browserEvidence } from './evidence';
import { syntheticFamilyHeaders } from './synthetic-family';

const api = `http://localhost:${process.env.E2E_API_PORT ?? '4107'}/api`, evidence = browserEvidence('textbook-course-checks');

async function fixture(page: Page) {
  const headers = await syntheticFamilyHeaders(page), nonce = crypto.randomUUID(), principal = 'unit-checks-' + nonce + '@local.test', credential = 'Unit-checks-' + nonce;
  let token = '';
  async function call(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST', expectedError?: number) {
    const response = await fetch(api + path, { method, headers: { ...headers, ...(token ? { Authorization: 'Bearer ' + token } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = await response.json();
    if (expectedError !== undefined) { expect(response.status, path).toBe(expectedError); return value.error; }
    expect(response.ok, path + ':' + JSON.stringify(value.error)).toBe(true); return value.data;
  }
  token = (await call('/auth/register', { principal, credential })).token;
  const child = (await call('/students', { nickname: '单元摸底测试', grade: 5, preferredSessionMinutes: 15, defaultVersionMap: { math: 'common', chinese: 'common', english: 'common' } })).profile;
  const atomIds = ['core:math:fractionadd', 'core:math:fractionsubtract'];
  await call(`/students/${child.id}/learning-scope`, { subject: 'math', grade: 5, term: 'upper', textbookVolumeId: null, textbookVersion: '单元摸底测试范围', learnedAtomIds: atomIds,
    currentAtomId: atomIds[0], minutesPerSession: 15, progressMode: 'knowledge', selectedLessonIds: [] }, 'PUT');
  async function createCourse(title: string) {
    const draft = { studentId: child.id, subject: 'math', title };
    const preview = await call('/learning/studio/courses/preview', draft);
    return call('/learning/studio/courses', { ...draft, objective: preview.objective, previewFingerprint: preview.fingerprint, requestKey: crypto.randomUUID() });
  }
  const course = await createCourse('单元摸底与核查');
  await page.goto('/parent/login'); await page.getByLabel('登录账号').fill(principal); await page.getByLabel('密码').fill(credential);
  await page.getByRole('button', { name: '登录，查看学习记录 →', exact: true }).click(); await expect(page).toHaveURL(/\/studio(?:\?|$)/);
  const href = '/studio?' + new URLSearchParams({ view: 'courses', course: course.id, student: child.id, subject: 'math' });
  const targets = [...new Set(course.units[0].lessons.filter((lesson: any) => lesson.kind === 'learn').map((lesson: any) => lesson.atomId))];
  return { call, href, targets, course, createCourse };
}

const source = (course: any) => ({ courseId: course.id, courseRevision: course.contentRevision ?? 0,
  courseFingerprint: course.fingerprint, unitId: course.units[0].id });

const card = (page: Page, name: string) => page.getByRole('article', { name, exact: true });
const assessment = (page: Page) => page.getByRole('dialog', { name: '课程评测与报告' });
const prepare = (page: Page, button: ReturnType<Page['getByRole']>) => Promise.all([
  page.waitForResponse(response => response.url().endsWith('/api/diagnostics/blueprints') && response.request().method() === 'POST'),
  button.click(),
]).then(async ([response]) => (await response.json()).data);

test('textbook course: each unit takes a baseline of its own targets first, then an independent check on unseen items', async ({ page }) => {
  test.setTimeout(150_000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const { call, href, targets, course } = await fixture(page);
  await page.goto(href); await page.getByRole('tab', { name: '验证', exact: true }).click();
  await expect(card(page, '本单元独立核查').getByRole('button', { name: '准备本单元核查', exact: true })).toBeDisabled();
  await expect(card(page, '本单元独立核查')).toContainText('先完成本单元课前摸底');
  await page.getByRole('tab', { name: '单元', exact: true }).click();
  await expect(page.getByRole('link', { name: '打开独立核查 →', exact: true })).toHaveCount(0);
  await expect(card(page, '本单元独立核查')).toBeVisible();

  await page.getByRole('tab', { name: '摸底', exact: true }).click();
  await expect(card(page, '本单元课前摸底')).toContainText('未开始');
  await page.screenshot({ path: evidence + '/baseline-not-started.png', fullPage: true });
  const baselineUrl = page.url();
  const baselinePlan = await prepare(page, card(page, '本单元课前摸底').getByRole('button', { name: '准备本单元摸底', exact: true }));
  await expect(assessment(page)).toBeVisible();
  await expect(page).toHaveURL(baselineUrl);
  expect(baselinePlan.blueprint.intent).toBe('baseline');
  expect(baselinePlan.courseOrigin).toMatchObject(source(course));
  expect(baselinePlan.courseOrigin.targetVersions).toEqual(targets.map(atomId =>
    ({ atomId, version: expect.any(Number), fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) })));
  expect([...baselinePlan.blueprint.targetAtomIds].sort()).toEqual([...targets].sort());
  await expect(page.getByRole('region', { name: '本次评测范围与题组', exact: true })).toBeVisible();
  const [started] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/diagnostics/blueprints/' + encodeURIComponent(baselinePlan.id) + '/start')),
    page.getByRole('button', { name: '准备好了，开始这一组 →', exact: true }).click(),
  ]);
  const baseline = (await started.json()).data, baselineId = baseline.id;
  expect(baseline.courseOrigin).toEqual(baselinePlan.courseOrigin);
  expect(baseline.courseTargetsCovered).toBe(true);
  for (let index = 0; index < baseline.items.length; index++) {
    // Answer whatever the current item asks for: every blank, otherwise the first choice.
    const dialog = assessment(page), submit = dialog.getByRole('button', { name: '提交，下一步 →', exact: true });
    await expect(submit).toBeVisible();
    const boxes = dialog.getByRole('textbox'), blanks = await boxes.count();
    for (let blank = 0; blank < blanks; blank++) await boxes.nth(blank).fill('1');
    if (!blanks) await (await page.getByRole('radio').count() ? page.getByRole('radio') : page.getByRole('checkbox')).first().check();
    await page.getByRole('button', { name: '提交，下一步 →', exact: true }).click();
    await expect.poll(async () => (await call('/diagnostics/sessions/' + baselineId)).answeredCount).toBe(index + 1);
  }
  await expect.poll(async () => (await call('/diagnostics/sessions/' + baselineId)).status).toBe('completed');
  await expect(assessment(page).getByRole('heading', { name: '从知识点看清下一步。' })).toBeVisible();
  await expect(page).toHaveURL(baselineUrl);
  await assessment(page).getByRole('button', { name: '返回课程' }).click();
  const report = card(page, '本单元课前摸底').getByRole('link', { name: '查看报告', exact: true });
  await expect(report).toHaveAttribute('href', new RegExp('/studio/reports\\?.*session=' + baselineId));
  await report.click();
  await expect(assessment(page).getByRole('heading', { name: '从知识点看清下一步。' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(assessment(page)).toHaveCount(0);
  await page.getByRole('tab', { name: '验证', exact: true }).click();
  const check = card(page, '本单元独立核查').getByRole('button', { name: '准备本单元核查', exact: true });
  await expect(check).toBeEnabled(); await page.screenshot({ path: evidence + '/check-ready.png', fullPage: true });
  const checkUrl = page.url(), checkPlan = await prepare(page, check);
  await expect(assessment(page)).toBeVisible();
  await expect(page).toHaveURL(checkUrl);
  expect(checkPlan.blueprint.intent).toBe('verification');
  expect(checkPlan.courseOrigin).toEqual(baseline.courseOrigin);
  expect([...checkPlan.blueprint.targetAtomIds].sort()).toEqual([...targets].sort());
  const independent = await call('/diagnostics/blueprints/' + checkPlan.id + '/start', {}), exposed = new Set(baseline.items.map((item: any) => item.questionId));
  expect(independent.courseOrigin).toEqual(baseline.courseOrigin);
  expect(independent.items.length).toBeGreaterThan(0);
  expect(independent.items.every((item: any) => !exposed.has(item.questionId))).toBe(true);
  await assessment(page).getByRole('button', { name: '返回课程' }).click();
  await expect(card(page, '本单元独立核查').getByRole('link', { name: '继续作答', exact: true })).toHaveAttribute('href', new RegExp('/studio/assessment\\?.*session=' + independent.id));
  await expect(page.getByRole('region', { name: '本课核查与复测记录', exact: true }).locator('li').first()).toContainText('独立核查');
  expect(errors).toEqual([]);
});

test('a completed generic or parallel-course baseline cannot unlock the same targets in this course', async ({ page }) => {
  test.setTimeout(150_000);
  const { call, href, targets, course, createCourse } = await fixture(page);
  const parallel = await createCourse('同一知识范围的平行课程');
  expect(parallel.id).not.toBe(course.id);
  expect(parallel.units[0].id).toBe(course.units[0].id);
  expect(parallel.focusAtomIds).toEqual(course.focusAtomIds);
  const command = { studentId: course.studentId, subject: course.subject, targetAtomIds: targets, maxItems: 4, includePrerequisites: false };
  const blocked = { ...command, intent: 'verification', courseOrigin: source(course) };
  async function completeBaseline(courseOrigin?: ReturnType<typeof source>) {
    const session = await call('/diagnostics/sessions', { ...command, intent: 'baseline', courseOrigin });
    expect(session.items.length).toBeGreaterThan(0);
    const path = '/diagnostics/sessions/' + session.id;
    for (const item of session.items) await call(path + '/responses', { itemId: item.id, disposition: 'skip', elapsedMs: 500 });
    await call(path + '/complete', {});
    const result = await call(path);
    expect(result.status).toBe('completed');
    return result;
  }
  const legacy = await completeBaseline();
  expect(legacy.courseOrigin).toBeUndefined();
  await call('/diagnostics/sessions', blocked, 'POST', 409);
  const other = await completeBaseline(source(parallel));
  expect(other.courseTargetsCovered).toBe(true);
  expect(other.courseOrigin).toMatchObject(source(parallel));
  await call('/diagnostics/blueprints', { ...blocked, requestKey: crypto.randomUUID() }, 'POST', 409);
  await call('/diagnostics/sessions', blocked, 'POST', 409);
  const query = new URLSearchParams({ studentId: course.studentId, subject: course.subject, courseId: course.id, unitId: course.units[0].id });
  expect(await call('/diagnostics/sessions?' + query)).toEqual([]);
  await page.goto(href);
  await page.getByRole('tab', { name: '摸底', exact: true }).click();
  await expect(card(page, '本单元课前摸底').getByRole('button', { name: '准备本单元摸底', exact: true })).toBeEnabled();
  const related = page.getByRole('region', { name: '相关学习记录', exact: true });
  await expect(related.getByRole('link', { name: '查看报告 →', exact: true })).toHaveAttribute('href', new RegExp('session=' + legacy.id));
  await expect(page.getByRole('region', { name: '本课摸底记录', exact: true }).locator('li')).toHaveCount(0);
  await expect(page.locator('a[href*="session=' + other.id + '"]')).toHaveCount(0);
  await page.getByRole('tab', { name: '验证', exact: true }).click();
  await expect(card(page, '本单元独立核查').getByRole('button', { name: '准备本单元核查', exact: true })).toBeDisabled();
  await page.screenshot({ path: evidence + '/parallel-course-locked.png', fullPage: true });
});
