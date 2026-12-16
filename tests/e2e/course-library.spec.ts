import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { syntheticFamilyHeaders } from './synthetic-family';

const api = `http://localhost:${process.env.E2E_API_PORT ?? '4107'}/api`;
const adultCourse = (page: Page) => page.getByRole('link', { name: '打开课程：社会学概论', exact: true });
async function expectChildLibrary(page: Page, studentId: string) {
  await expect(page.getByLabel('学习对象', { exact: true })).toHaveValue(studentId);
  await expect(page.getByRole('heading', { name: '我的课程', exact: true })).toBeVisible();
  await expect(page.locator('.ws-course-ticket[data-course-type="adult"]')).toHaveCount(0);
  await expect(page.getByLabel('课程类型').locator('option[value="adult"]')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '教学课堂 ↗', exact: true })).toHaveCount(0);
  await expect(adultCourse(page)).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/社会学概论|继续成人独立课|成人独立课已读微课/);
}

async function fixture(page: Page, withCourses = true) {
  const key = `${Date.now()}-${Math.floor(Math.random() * 100000)}`, principal = `library-${key}@local.test`, credential = `Library-${key}`;
  const registration = await fetch(api + '/auth/register', { method: 'POST', headers: await syntheticFamilyHeaders(page), body: JSON.stringify({ principal, credential }) });
  expect(registration.status).toBe(201); const { data } = await registration.json();
  const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + data.token };
  async function call(path: string, body: object) {
    const response = await fetch(api + path, { method: 'POST', headers, body: JSON.stringify(body) });
    expect(response.status).toBe(201); return (await response.json()).data;
  }
  let studentId = '', courses: any[] = [];
  if (withCourses) {
    studentId = (await call('/students', { nickname: '课程库验收', grade: 5, preferredSessionMinutes: 15, defaultVersionMap: { math: 'common', chinese: 'common', english: 'common' } })).profile.id;
    const scope = await fetch(api + `/students/${studentId}/learning-scope`, { method: 'PUT', headers, body: JSON.stringify({ subject: 'math', grade: 5, term: 'upper', textbookVolumeId: null, textbookVersion: '知识点验收教材', learnedAtomIds: ['core:math:fractionadd'], currentAtomId: 'core:math:fractionadd', minutesPerSession: 15, progressMode: 'knowledge', selectedLessonIds: [] }) });
    expect(scope.status).toBe(200);
    for (const title of ['A待学分数', 'B在读分数', 'C读完分数']) {
      const preview = await call('/learning/studio/courses/preview', { studentId, subject: 'math', title });
      courses.push(await call('/learning/studio/courses', { studentId, subject: 'math', title, objective: preview.objective, previewFingerprint: preview.fingerprint, requestKey: crypto.randomUUID() }));
    }
    const finished = await call('/learning/classroom/sessions', { studioCourseId: courses[2].id, lessonId: courses[2].units[0].lessons.find((lesson: any) => lesson.kind === 'learn').id });
    const complete = await fetch(api + '/learning/classroom/sessions/' + finished.id, { method: 'PATCH', headers, body: JSON.stringify({ expectedRevision: finished.revision, cursor: finished.lesson.steps.length - 1, revealed: finished.lesson.steps.length, completed: true,presentationVersion:finished.presentation.version,unitId:finished.presentation.tracks[finished.lesson.steps.at(-1).id].units[0].id }) });
    expect(complete.status).toBe(200);
    await call('/learning/classroom/sessions', { studioCourseId: courses[1].id, lessonId: courses[1].units[0].lessons.find((lesson: any) => lesson.kind === 'learn').id });
  }
  await page.goto('/parent/login'); await page.getByLabel('登录账号').fill(principal); await page.getByLabel('密码').fill(credential);
  await page.getByRole('button', { name: '登录，查看学习记录 →' }).click(); await expect(page).toHaveURL(/\/studio(?:\?|$)/);
  await page.evaluate(() => localStorage.setItem('studyagent.classroom.tour', 'done'));
  await page.goto('/studio?' + new URLSearchParams({ view: 'courses', ...(studentId ? { student: studentId } : {}), subject: 'math' }));
  if (studentId) await expectChildLibrary(page, studentId);
  else {
    await expect(page.getByLabel('学习对象', { exact: true })).toHaveValue('self');
    await expect(adultCourse(page)).toBeVisible();
  }
  return { studentId, courses, call };
}

test('family library adds the rounding template once, confirms grade differences and reopens the same classroom', async ({ page }) => {
  test.setTimeout(120000);
  const { call } = await fixture(page, false);
  const templates = page.getByRole('region', { name: '自编课程模板' });
  await expect(templates).toHaveCount(0);
  const createChild = async (grade: number) => (await call('/students', {
    nickname: '数轴学习' + grade, grade, preferredSessionMinutes: 15, defaultVersionMap: { math:'common', chinese:'common', english:'common' }
  })).profile.id as string;
  const same = await createChild(4), different = await createChild(3);
  const library = (student: string) => '/studio?' + new URLSearchParams({ view:'courses', student, subject:'math' });
  await page.goto(library(same));
  await expectChildLibrary(page, same);
  await page.getByLabel('学科', { exact:true }).selectOption('english');
  await expect(templates).toHaveCount(0);
  await page.getByLabel('学科', { exact:true }).selectOption('math');
  await expect(templates).toContainText('四年级数学上册 · 大数的认识');
  await page.getByLabel('课程年级').selectOption('5');
  await expect(templates).toHaveCount(0);
  await page.getByLabel('课程年级').selectOption('4');
  await page.getByLabel('搜索课程').fill('四年级数学上册');
  await page.getByLabel('内容来源').selectOption('authored');
  await expect(templates.getByRole('checkbox')).toHaveCount(0);
  const add = templates.getByRole('button', { name:'添加到当前档案' });
  const added = () => page.waitForResponse(response => response.url().endsWith('/api/learning/source-courses/templates') && response.request().method() === 'POST');
  const first = added();
  await add.click();
  const response = await first;
  expect(response.request().postDataJSON()).toMatchObject({studentId:same, confirmGradeDifference:false});
  const course = (await response.json()).data;
  expect(course).toMatchObject({grade:4, origin:'study-template', status:'active'});
  const card = page.locator('.ws-course-ticket').filter({hasText:'大数的认识'});
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('StudyAgent 自编');
  await expect(card.locator('.ws-ticket-next')).toBeFocused();
  await card.locator('.ws-ticket-next').click();
  const advance = page.getByRole('button', { name:'下一步 ›', exact:true });
  await advance.click();
  const position = page.locator('.cl-session-navigation');
  await expect(position).toContainText('2 /');
  const sessionId = new URL(page.url()).searchParams.get('session');
  expect(sessionId).toBeTruthy();
  const lab = page.getByRole('region', { name:'整万数取近似数实验' });
  for (const [number, prediction, output] of [[649999, 65, 65],[644999, 65, 64],[645000, 65, 65]]) {
    await lab.getByRole('button', { name:String(number), exact:true }).click();
    await lab.getByRole('button', { name:'约 ' + prediction + ' 万', exact:true }).click();
    await expect(lab.getByRole('status')).toContainText(number + ' ≈ ' + output + '万');
  }
  await expect(lab.getByRole('img', { name:'放大中点附近，各刻度相差1' })).toBeVisible();
  if (process.env.E2E_LIBRARY_SNAPSHOT) {
    await page.setViewportSize({width:390,height:844});
    const title = await page.locator('.cl-titlebar .cl-title').boundingBox();
    const tabs = await page.locator('.cl-mobile-tabs').boundingBox();
    expect(title && tabs && title.x + title.width < tabs.x).toBe(true);
    await lab.scrollIntoViewIfNeeded();
    await capture(page,'rounding-class');
    await lab.screenshot({path:'data/qa/course-library/rounding-lab.png'});
  }
  await page.getByRole('button', { name:'离开课堂', exact:true }).click();
  await page.getByRole('button', { name:'保存并离开' }).click();
  const meta = page.locator('.sc-course-meta');
  await expect(meta).toContainText('StudyAgent 自编课');
  await expect(meta).not.toContainText('所选模型');
  await expect(page.locator('.sc-lesson')).toContainText('3 道自编练习');
  await page.getByRole('tab', { name:'资料', exact:true }).click();
  await expect(page.getByRole('tabpanel', { name:'资料', exact:true })).toBeVisible();
  await expect(page.locator('.sc-generation-origin')).toHaveCount(0);
  await page.getByRole('tab', { name:'验证', exact:true }).click();
  const estimates = page.getByRole('region', { name:'课程目标（估计）', exact:true });
  await expect(estimates).toContainText('提示后答对按一半计。至少 3 题才给出估计');
  await expect(estimates).toContainText('不代表知识点掌握度，也不进入正式测量');
  await expect(estimates).not.toContainText('AI 课程');
  await page.getByRole('link', { name:/返回我的课程/ }).click();
  await expect(page.getByLabel('搜索课程')).toHaveValue('四年级数学上册');
  await expect(card).toHaveCount(1);
  await expect(add).toHaveCount(0);
  await card.locator('.ws-ticket-next').click();
  await expect(position).toContainText('2 /');
  expect(new URL(page.url()).searchParams.get('session')).toBe(sessionId);
  await page.goto(library(different));
  await page.setViewportSize({ width:390, height:844 });
  await expect(add).toBeDisabled();
  await expect(add).toBeInViewport({ratio:1});
  await capture(page,'add-template');
  const options = page.getByRole('button',{name:/按年级、类型和来源筛选/});
  await options.focus(); await page.keyboard.press('Enter');
  await expect(page.getByLabel('课程年级')).toBeVisible();
  await page.getByRole('button',{name:/收起筛选/}).click();
  await expect(page.getByLabel('课程年级')).toBeHidden();
  await templates.getByRole('checkbox', { name:/确认跨年级添加/ }).check();
  await expect(add).toBeEnabled();
  const second = added();
  await add.click();
  const reply = await second;
  expect(reply.request().postDataJSON()).toMatchObject({ studentId:different, confirmGradeDifference:true });
  expect((await reply.json()).data.id).not.toBe(course.id);
  await expect(card).toContainText('未开始');
  await expect(page.getByLabel('学习对象', { exact:true }).locator('option:checked')).toContainText('3年级');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});
async function capture(page: Page, name: string) {
  if (!process.env.E2E_LIBRARY_SNAPSHOT) return;
  mkdirSync('data/qa/course-library', { recursive: true });
  await page.screenshot({ path: `data/qa/course-library/${name}.png`, fullPage: true });
}

test('a new family switches from profiles to the child library and back to independent courses', async ({ page }) => {
  test.setTimeout(90000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await fixture(page, false);
  const profileLink = page.getByLabel('学习工作台导航', { exact: true }).getByRole('link', { name: '学习档案', exact: true });
  await page.getByRole('link', { name: '添加孩子档案', exact: true }).click();
  await expect(page).toHaveURL(/\/studio\/profiles(?:\?|$)/);
  const nickname = '四年级选课验收';
  await page.getByLabel('孩子昵称', { exact: true }).fill(nickname);
  await page.getByRole('combobox', { name: '当前年级', exact: true }).selectOption('4');
  const creating = page.waitForResponse(response => response.url().endsWith('/api/students') && response.request().method() === 'POST');
  await page.getByRole('button', { name: '保存档案', exact: true }).click();
  const reply = await creating; expect(reply.status()).toBe(201);
  const { profile } = (await reply.json()).data;
  expect(profile).toMatchObject({ nickname, grade: 4 });
  await expect(page.getByRole('heading', { name: nickname, exact: true })).toBeVisible();
  const child = page.getByRole('article', { name: nickname, exact: true });
  await expect(child.getByRole('status').filter({ hasText: '档案已保存' })).toHaveText('档案已保存。选课时先打开数学，可在顶部切换学科。');
  const switchLink = child.getByRole('link', { name: '切换到孩子并选课', exact: true });
  await expect(switchLink).toBeFocused();
  const adultReads: string[] = [];
  page.on('request', request => {
    const { pathname } = new URL(request.url());
    if (pathname === '/api/learning/classroom/catalog') adultReads.push(pathname);
  });
  await switchLink.click();
  await expect(page).toHaveURL(url => url.pathname === '/studio' && url.searchParams.get('view') === 'courses' &&
    url.searchParams.get('student') === profile.id && url.searchParams.get('subject') === 'math' && !url.searchParams.has('courseScope'));
  const learner = page.getByLabel('学习对象', { exact: true }), subject = page.getByLabel('学科', { exact: true });
  const add = page.getByRole('button', { name: '按学习范围添加课程', exact: true });
  await expectChildLibrary(page, profile.id);
  await expect(page.getByText('正在为', { exact: true })).toBeVisible();
  await expect(learner.locator('option:checked')).toHaveText(nickname + ' · 4年级');
  await expect(subject).toHaveValue('math');
  await expect(page.locator('.ws-course-ticket')).toHaveCount(0);
  await expect(add).toBeEnabled();
  const scope = page.getByRole('link', { name: '确认已学范围', exact: true });
  await expect(scope).toBeVisible();
  await expect(scope).toHaveAttribute('href', '/studio/assessment?' + new URLSearchParams({ studentId: profile.id, subject: 'math' }));
  await subject.selectOption('english');
  await expect(subject).toHaveValue('english'); await expectChildLibrary(page, profile.id);
  await subject.selectOption('math');
  await expect(subject).toHaveValue('math'); await expectChildLibrary(page, profile.id);
  await page.getByLabel('课程类型').selectOption('primary');
  await page.getByLabel('课程年级').selectOption('4');
  await page.getByLabel('搜索课程').fill('社会学概论');
  await expect(page.getByRole('heading', { name: '没有匹配的课程', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('课程年级')).toHaveValue('4');
  await expect(page.getByLabel('搜索课程')).toHaveValue('社会学概论');
  await expectChildLibrary(page, profile.id);
  await page.getByRole('button', { name: '查看全部课程', exact: true }).click();
  await expect(page.getByLabel('课程年级')).toHaveValue('all');
  await expect(page.getByLabel('搜索课程')).toHaveValue('');
  await expect(add).toBeEnabled();
  await capture(page, 'new-family-child');
  expect(adultReads).toEqual([]);
  await learner.selectOption('self');
  await expect(learner.locator('option:checked')).toHaveText('我自己 · 独立学习');
  await expect(subject).toHaveCount(0);
  await expect(adultCourse(page)).toBeVisible();
  await expect(page.getByRole('link', { name: '教学课堂 ↗', exact: true })).toBeVisible();
  await expect(page.getByText('开始成人独立课', { exact: true })).toBeVisible();
  await expect(page.getByText('继续成人独立课', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('课程类型').locator('option[value="primary"]')).toHaveCount(0);
  await expect(page.locator('.ws-course-ticket[data-course-type="primary"]')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '添加孩子档案', exact: true })).toHaveCount(0);
  await page.reload();
  await expect(learner).toHaveValue('self'); await expect(adultCourse(page)).toBeVisible();
  await profileLink.click();
  await switchLink.click();
  await expectChildLibrary(page, profile.id); await expect(subject).toHaveValue('math');
  await expect(add).toBeEnabled();
  expect(errors).toEqual([]);
});

test('course filters use actual reading states, combine and restore through reload and browser history', async ({ page }) => {
  test.setTimeout(90000); const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const { studentId } = await fixture(page); const cards = page.locator('.ws-course-ticket'); await expect(cards).toHaveCount(3);
  await expect(page.locator('.ws-course-ticket[data-course-type="primary"]')).toHaveCount(3);
  await page.getByRole('tab', { name: '未开始', exact: true }).click(); await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('A待学分数');
  await expect(page.getByRole('button', { name: '打开课程：B在读分数' })).toHaveCount(0);
  await page.getByRole('tab', { name: '进行中', exact: true }).click(); await expect(cards).toHaveCount(1); await expect(cards.first()).toContainText('B在读分数');
  await page.goBack(); await expect(page.getByRole('tab', { name: '未开始', exact: true })).toHaveAttribute('aria-selected', 'true'); await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('A待学分数');
  await page.goForward(); await expect(cards).toHaveCount(1); await expect(cards.first()).toContainText('B在读分数');
  await page.getByRole('tab', { name: '已完成', exact: true }).click(); await expect(cards).toHaveCount(1); await expect(cards.first()).toContainText('C读完分数'); await expect(cards.first()).toContainText('讲解已读');
  await page.getByRole('button', { name: '清除筛选' }).click(); await page.getByLabel('内容来源').selectOption('authored'); await expect(cards).toHaveCount(0);
  await page.getByLabel('课程类型').selectOption('primary'); await expect(cards).toHaveCount(0); await page.getByRole('button', { name: '查看全部课程' }).click();
  await page.getByLabel('内容来源').selectOption('curriculum'); await expect(cards).toHaveCount(3);
  await page.getByLabel('最近学习', { exact: true }).selectOption('7'); await expect(cards).toHaveCount(2);
  await page.getByRole('button', { name: '清除筛选' }).click(); await page.getByLabel('课程类型').selectOption('primary');
  await page.getByLabel('课程年级').selectOption('4'); await expect(cards).toHaveCount(0);
  await page.getByLabel('课程年级').selectOption('5'); await expect(cards).toHaveCount(3);
  await page.getByLabel('课程排序').selectOption('title'); await expect(cards).toHaveCount(3); await expect(cards.first()).toContainText('A待学分数');
  await page.getByLabel('搜索课程').fill('知识点验收教材'); await expect(cards).toHaveCount(3); await page.reload();
  await expect(page.getByLabel('搜索课程')).toHaveValue('知识点验收教材'); await expect(page.getByLabel('课程类型')).toHaveValue('primary'); await expect(page.getByLabel('课程排序')).toHaveValue('title'); await expect(cards).toHaveCount(3);
  await expect(page.getByLabel('课程年级')).toHaveValue('5'); await expectChildLibrary(page, studentId);
  await expect(page.getByRole('link', { name: /GESP C\+\+/ })).toHaveAttribute('href', /\/parent\/gesp\?studentId=/);
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 1000 }); await capture(page, String(width));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Course library overflow at ' + width).toBe(true);
    expect(await page.locator('.ws-ticket-main').evaluateAll(cards => cards.every(card => card.querySelector('.ws-ticket-progress>span')!.getBoundingClientRect().right <= card.getBoundingClientRect().right)), 'Reading count must stay inside the card at ' + width).toBe(true);
  }
  expect(errors).toEqual([]);
});

test('adult outline, unit controls and classroom exit retain course-library conditions', async ({ page }) => {
  await fixture(page, false);
  await page.goto('/studio?view=courses&courseScope=adult&courseGrade=4&courseType=primary');
  await expect(adultCourse(page)).toBeVisible();
  await expect(page.getByLabel('课程类型')).toHaveValue('all');
  await expect(page.getByLabel('课程年级')).toHaveCount(0);
  await page.getByLabel('内容来源').selectOption('authored');
  await expect(page.locator('.ws-course-ticket')).toHaveCount(1);
  await expect(adultCourse(page)).toBeVisible();
  await page.getByLabel('课程类型').selectOption('adult'); await page.getByLabel('搜索课程').fill('社会学');
  await page.getByRole('link', { name: '打开课程：社会学概论' }).click();
  await page.locator('.cl-unit-nav button').nth(1).click(); await page.getByRole('tab', { name: '练习', exact: true }).click();
  await expect(page.locator('.cl-exam')).toContainText('12 道新情境题');
  await page.locator('.cl-learn').first().click(); await expect(page.locator('.cl-room')).toBeVisible();
  await page.getByRole('button', { name: '离开课堂', exact: true }).click(); await page.getByRole('button', { name: '保存并离开' }).click();
  await expect(page.locator('.cl-unit-nav button').nth(1)).toHaveAttribute('data-active', 'true');
  await page.getByRole('link', { name: '× 退出课程', exact: true }).click();
  await expect(page.getByLabel('内容来源')).toHaveValue('authored');
  await expect(page.getByLabel('课程类型')).toHaveValue('adult'); await expect(page.getByLabel('搜索课程')).toHaveValue('社会学');
  await expect(page.locator('.ws-course-ticket')).toHaveCount(1); await expect(page.locator('.ws-course-ticket').first()).toHaveAttribute('data-course-state', 'active');
});

test('primary course and approved classroom return to the original filtered course and unit', async ({ page }) => {
  const { studentId } = await fixture(page); await page.getByLabel('课程类型').selectOption('primary'); await page.getByLabel('搜索课程').fill('A待学');
  await page.getByRole('button', { name: '打开课程：A待学分数', exact: true }).click(); await expect(page.getByRole('heading', { name: 'A待学分数', exact: true })).toBeVisible();
  await page.locator('.cl-learn').first().click(); await expect(page.locator('.cl-room')).toBeVisible();
  await page.getByRole('button', { name: '离开课堂', exact: true }).click(); await page.getByRole('button', { name: '保存并离开' }).click();
  await expect(page.getByRole('heading', { name: 'A待学分数', exact: true })).toBeVisible(); await expect(page).toHaveURL(new RegExp('student=' + studentId));
  await page.getByRole('button', { name: '× 退出课程', exact: true }).click();
  await expect(page.getByLabel('课程类型')).toHaveValue('primary'); await expect(page.getByLabel('搜索课程')).toHaveValue('A待学'); await expect(page.locator('.ws-course-ticket')).toHaveCount(1);
  await expect(page.locator('.ws-course-ticket').first()).toHaveAttribute('data-course-state', 'active');
});
