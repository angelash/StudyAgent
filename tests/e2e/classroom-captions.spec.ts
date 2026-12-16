import { test,expect,type Page } from '@playwright/test';
import { browserEvidence } from './evidence';
const api=`http://localhost:${process.env.E2E_API_PORT??4107}/api`,evidence=browserEvidence('classroom-captions');let address=0;
type Fixture={session:any;actor:any;url:string};
function wav(seconds=3){const samples=Math.floor(seconds*16000),bytes=Buffer.alloc(44+samples*2);bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVE',8);bytes.write('fmt ',12);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(16000,24);bytes.writeUInt32LE(32000,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(samples*2,40);for(let i=0;i<samples;i++)bytes.writeInt16LE(Math.round(800*Math.sin(i*2*Math.PI*440/16000)),44+i*2);return bytes;}
// Both the upgrade and the regular session routes return the complete session.
// A resumed, already revealed step no longer makes a redundant progress PATCH.
async function decorate(page: Page, id: string) {
  await page.route(/\/api\/learning\/classroom\/sessions\/[^/?]+(?:\/presentation)?$/, async route => {
    const response = await route.fetch(), body = await response.json();
    if (body.data?.id === id) body.data.speech = {
      available: true, provider: 'minimax', defaultVoice: 'caption-fixture-a',
      voices: [{ id: 'caption-fixture-a', label: '测试声线 A' }, { id: 'caption-fixture-b', label: '测试声线 B' }]
    };
    await route.fulfill({ response, json: body });
  });
}
async function enter(page:Page,mode='current'):Promise<Fixture>{const suffix=Date.now()+'-'+Math.floor(Math.random()*100000),principal='captions-'+suffix+'@local.test',credential='Captions-only-'+suffix,response=await fetch(api+'/auth/register',{method:'POST',headers:{'content-type':'application/json','x-forwarded-for':'127.23.0.'+(++address)},body:JSON.stringify({principal,credential})});expect(response.status).toBe(201);const actor=(await response.json()).data;
  await page.addInitScript(()=>localStorage.setItem('studyagent.classroom.tour','done'));await page.goto('/parent/login');await page.getByLabel('登录账号').fill(principal);await page.getByLabel('密码').fill(credential);await page.getByRole('button',{name:'登录，查看学习记录 →'}).click();await expect(page).toHaveURL(/\/studio(?:\?|$)/);
  const fixture=await fetch(api+'/qa/classroom-captions',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+actor.token},body:JSON.stringify({mode})});expect(fixture.status).toBe(201);const session=(await fixture.json()).data;await decorate(page,session.id);const url='/studio/classroom?'+new URLSearchParams({lesson:session.lessonId,session:session.id});await page.goto(url);await expect(page.locator('.cl-session-navigation')).toContainText('1 / '+session.lesson.steps.length);return{session,actor,url};
}
async function saved(fixture:Fixture){const response=await fetch(api+'/learning/classroom/sessions/'+fixture.session.id,{headers:{authorization:'Bearer '+fixture.actor.token}});expect(response.status).toBe(200);return(await response.json()).data;}
const settings=(page:Page)=>page.getByRole('dialog',{name:'课堂设置',exact:true});
const signal = (page: Page) => page.locator('.cl-signal[data-sync]');
const progressRoute = /\/api\/learning\/classroom\/sessions\/[^/?]+$/;

test('offline progress and a lost retry receipt recover without duplicate writes or accidental exit', async ({ page }) => {
  const fixture = await enter(page);
  const writes: number[] = [];
  await page.route(progressRoute, async route => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    writes.push(route.request().postDataJSON().expectedRevision);
    if (writes.length === 1) return route.abort('internetdisconnected');
    await route.fetch();
    await route.abort('failed');
  });
  await page.getByRole('button', { name: '下一步 ›', exact: true }).click();
  await expect(signal(page)).toHaveAttribute('title', '断点未同步');
  await page.getByRole('button', { name: '离开课堂', exact: true }).click();
  const exit = page.getByRole('dialog', { name: '离开课堂确认' });
  await expect(exit.getByRole('button', { name: '保存并离开' })).toBeDisabled();
  await exit.getByRole('button', { name: '重试同步' }).click();
  await expect(exit.getByRole('button', { name: '重试同步' })).toBeEnabled();
  await expect(exit).toContainText('断点未同步');
  await exit.getByRole('button', { name: '重试同步' }).click();
  await expect(exit).toContainText('断点已同步');
  await exit.getByRole('button', { name: '继续学习' }).click();
  await expect(page.locator('.cl-session-navigation')).toContainText('2 / ');
  expect(writes).toEqual([fixture.session.revision, fixture.session.revision]);
  expect(await saved(fixture)).toMatchObject({ revision: fixture.session.revision + 1, cursor: 1, answers: [] });
});

test('a newer remote position and draft require explicit adoption and are never overwritten by retry', async ({ page }) => {
  const fixture = await enter(page);
  const old = fixture.session, units = old.presentation.tracks[old.lesson.steps[0].id].units;
  const response = await fetch(api + '/learning/classroom/sessions/' + old.id, {
    method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + fixture.actor.token },
    body: JSON.stringify({ expectedRevision: old.revision, cursor: 0, revealed: 1, sentenceCursor: 2,
      presentationVersion: old.presentation.version, unitId: units[2].id, projectDraft: '另一个页面的草稿' })
  });
  expect(response.ok).toBe(true);
  await page.getByRole('button', { name: '下一步 ›', exact: true }).click();
  await expect(signal(page)).toHaveAttribute('title', '断点冲突');
  await page.getByRole('button', { name: '核对最新断点' }).click();
  await expect(page.locator('.cl-subtitle')).toHaveText(units[0].text);
  await page.getByRole('button', { name: '载入已保存断点', exact: true }).click();
  await expect(page.locator('.cl-subtitle')).toHaveText(units[2].text);
  await page.getByRole('tab', { name: '单元项目' }).click();
  await expect(page.getByLabel('我的项目草稿')).toHaveValue('另一个页面的草稿');
  expect(await saved(fixture)).toMatchObject({ revision: old.revision + 1, cursor: 0, sentenceCursor: 2, answers: [] });
});

test('mute keeps narration moving and a slow save does not stall captions or let exit skip the final receipt', async ({ page }) => {
  const fixture = await enter(page);
  const units = fixture.session.presentation.tracks[fixture.session.lesson.steps[0].id].units;
  const writes: number[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(progressRoute, async route => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    writes.push(route.request().postDataJSON().sentenceCursor);
    if (writes.length === 1) await held;
    await route.fallback();
  });
  await page.route('**/api/learning/classroom/sessions/*/narration/*', route =>
    route.fulfill({ contentType: 'audio/wav', body: wav(1.4) }));
  await page.getByRole('button', { name: '继续讲解', exact: true }).click();
  await expect(page.locator('.cl-speaking')).toContainText('老师正在讲解');
  await page.getByRole('button', { name: '静音讲解', exact: true }).click();
  await expect(page.getByRole('button', { name: '暂停讲解', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '开启讲解声音', exact: true }).click();
  await expect(page.locator('.cl-subtitle')).toHaveText(units[2].text, { timeout: 10000 });
  await expect(signal(page)).toHaveAttribute('title', '正在同步断点');
  await page.getByRole('button', { name: '离开课堂', exact: true }).click();
  const exit = page.getByRole('dialog', { name: '离开课堂确认' });
  await exit.getByRole('button', { name: '保存并离开' }).click();
  await expect(exit).toBeVisible();
  expect(writes).toEqual([1]);
  release();
  await expect(exit).toHaveCount(0);
  expect(writes).toEqual([1, 2]);
  expect(await saved(fixture)).toMatchObject({ cursor: 0, sentenceCursor: 2, revision: fixture.session.revision + 2 });
});

async function openSettings(page:Page){await page.getByRole('button',{name:'课堂设置',exact:true}).click();await expect(settings(page)).toBeVisible();}
async function startUpgrade(page:Page){await openSettings(page);await settings(page).getByRole('button',{name:'更新字幕节奏',exact:true}).click();await expect(settings(page).getByRole('button',{name:'确认更新字幕',exact:true})).toBeVisible();const dialogBox=await settings(page).boundingBox(),closeBox=await settings(page).getByRole('button',{name:'关闭课堂设置',exact:true}).boundingBox();expect(closeBox!.y).toBeGreaterThanOrEqual(dialogBox!.y);expect(closeBox!.y+closeBox!.height).toBeLessThanOrEqual(dialogBox!.y+dialogBox!.height);}
async function screen(page:Page,name:string){if(!process.env.CI)await page.screenshot({path:evidence+'/'+name+'.png',fullPage:true});}

test('frozen English sentences drive audio, table rows, resume, voice selection and reply playback',async({page})=>{
  test.setTimeout(90000);const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.setViewportSize({width:1440,height:1000});const fixture=await enter(page),step=fixture.session.lesson.steps[0],units=fixture.session.presentation.tracks[step.id].units,requests:any[]=[];
  await page.route('**/api/learning/classroom/sessions/*/narration/*',async route=>{requests.push({...route.request().postDataJSON(),trackId:decodeURIComponent(route.request().url().split('/narration/')[1])});await route.fulfill({contentType:'audio/wav',body:wav()});});
  await page.getByRole('button',{name:'继续讲解',exact:true}).click();await expect(page.locator('.cl-subtitle')).toHaveText(units[0].text);await expect(page.locator('.cl-board-area tbody tr')).toHaveCount(1);await page.waitForTimeout(500);await expect(page.locator('.cl-subtitle')).toHaveText(units[0].text);await expect(page.locator('.cl-subtitle')).toHaveAttribute('data-sentence','1');await page.getByRole('button',{name:'暂停讲解',exact:true}).click();await expect(page.locator('.cl-board-area tbody tr')).toHaveCount(2);await expect(page.locator('.cl-subtitle')).toHaveText(units[1].text);
  expect(requests.slice(0,2).map(row=>[row.presentationVersion,row.unitId])).toEqual(units.slice(0,2).map((unit:any)=>['speech-v2',unit.id]));await page.reload();await expect(page.locator('.cl-subtitle')).toHaveText(units[1].text);await openSettings(page);await settings(page).getByRole('button',{name:/测试声线 B/}).click();await settings(page).getByRole('button',{name:'1.5×',exact:true}).click();await settings(page).getByRole('button',{name:'关闭课堂设置',exact:true}).click();
  await page.getByRole('button',{name:'继续讲解',exact:true}).click();await expect.poll(()=>requests.filter(row=>row.unitId===units[1].id&&row.voice==='caption-fixture-b').length).toBeGreaterThan(0);await page.getByRole('button',{name:'暂停讲解',exact:true}).click();
  await page.getByRole('button',{name:'♪ 朗读这段回答',exact:true}).click();await expect(page.locator('.cl-subtitle')).toHaveText(fixture.session.messages[0].speech.units[0].text);await page.getByRole('button',{name:'■ 停止朗读',exact:true}).click();await expect(page.locator('.cl-subtitle')).toHaveText(units[1].text);
  for(const width of [1440,768,390]){await page.setViewportSize({width,height:width===390?844:1000});if(width===390)await page.getByRole('button',{name:'白板',exact:true}).click();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);await screen(page,'english-'+width);}
  expect(errors).toEqual([]);
});

test('muted English reading follows the same frozen units without requesting audio',async({page})=>{
  const fixture=await enter(page),units=fixture.session.presentation.tracks[fixture.session.lesson.steps[0].id].units;let requests=0;
  await page.route('**/api/learning/classroom/sessions/*/narration/*',async route=>{requests++;await route.fulfill({contentType:'audio/wav',body:wav()});});
  await page.getByRole('button',{name:'静音讲解',exact:true}).click();await page.getByRole('button',{name:'继续讲解',exact:true}).click();await expect(page.locator('.cl-subtitle')).toHaveText(units[0].text);await expect(page.locator('.cl-subtitle')).toHaveAttribute('data-sentence','1');await page.getByRole('button',{name:'暂停讲解',exact:true}).click();await expect(page.locator('.cl-subtitle')).toHaveText(units[1].text);expect(requests).toBe(0);expect((await saved(fixture)).sentenceCursor).toBe(1);
  await page.waitForTimeout(1800);await expect(page.locator('.cl-subtitle')).toHaveText(units[1].text);await page.reload();await expect(page.locator('.cl-subtitle')).toHaveText(units[1].text);
});

test('an explicit legacy upgrade cancels an old pending track and restores focus at the mapped sentence',async({page})=>{
  test.setTimeout(90000);const fixture=await enter(page,'legacy'),old=fixture.session;let release!:()=>void,arrive!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;}),arrival=new Promise<void>(resolve=>{arrive=resolve;}),requests:any[]=[];
  await page.route('**/api/learning/classroom/sessions/*/narration/*',async route=>{const body=route.request().postDataJSON();requests.push(body);if(body.presentationVersion==='legacy-v1'){arrive();await held;}try{await route.fulfill({contentType:'audio/wav',body:wav(4)});}catch{/* The browser deliberately aborted the old request. */}});
  await page.getByRole('button',{name:'继续讲解',exact:true}).click();await arrival;await startUpgrade(page);await screen(page,'legacy-confirm');await settings(page).getByRole('button',{name:'确认更新字幕',exact:true}).click();await expect(settings(page)).toHaveCount(0);await expect(page.getByRole('button',{name:'课堂设置',exact:true})).toBeFocused();const updated=await saved(fixture),unit=updated.presentation.tracks[old.lesson.steps[0].id].units[updated.sentenceCursor];expect(updated.presentation.version).toBe('speech-v2');expect(updated.presentationRevisions).toHaveLength(1);expect(updated.cursor).toBe(old.cursor);expect(updated.revealed).toBe(old.revealed);release();await page.waitForTimeout(400);await expect(page.locator('.cl-subtitle')).toHaveText(unit.text);await expect(page.getByRole('button',{name:'继续讲解',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'继续讲解',exact:true}).click();await expect.poll(()=>requests.some(row=>row.presentationVersion==='speech-v2'&&row.unitId===unit.id)).toBe(true);await page.getByRole('button',{name:'暂停讲解',exact:true}).click();await page.reload();await expect(page.locator('.cl-subtitle')).toHaveText(unit.text);
});

test('lost upgrade acknowledgements replay the same command and stale tabs can read the current frozen version',async({page,context})=>{
  test.setTimeout(90000);const fixture=await enter(page,'legacy'),other=await context.newPage();await decorate(other,fixture.session.id);await other.goto(fixture.url);await expect(other.locator('.cl-subtitle')).toBeVisible();const keys:string[]=[];let lost=false;
  await page.route('**/api/learning/classroom/sessions/*/presentation',async route=>{keys.push(route.request().postDataJSON().requestKey);if(!lost){lost=true;await route.fetch();await route.abort('failed');}else await route.continue();});await startUpgrade(page);await settings(page).getByRole('button',{name:'确认更新字幕',exact:true}).click();await expect(settings(page).getByRole('alert')).toBeVisible();await settings(page).getByRole('button',{name:'确认更新字幕',exact:true}).click();await expect(settings(page)).toHaveCount(0);expect(keys).toHaveLength(2);expect(keys[0]).toBe(keys[1]);expect((await saved(fixture)).presentationRevisions).toHaveLength(1);
  await startUpgrade(other);await settings(other).getByRole('button',{name:'确认更新字幕',exact:true}).click();await expect(settings(other).getByRole('alert')).toContainText('字幕已在其他页面更新');await settings(other).getByRole('button',{name:'读取已保存的字幕状态',exact:true}).click();await expect(settings(other).getByText('当前逐句节奏',{exact:true})).toBeVisible();await expect(settings(other).getByRole('alert')).toHaveCount(0);await expect(settings(other).getByRole('button',{name:'更新字幕节奏',exact:true})).toHaveCount(0);await other.close();
});

test('closing confirmation sends nothing; cancelling an in-flight acknowledgement can read its committed state',async({page})=>{
  test.setTimeout(90000);const fixture=await enter(page,'legacy');let release!:()=>void,entered!:()=>void,commands=0;const gate=new Promise<void>(resolve=>{release=resolve;}),arrival=new Promise<void>(resolve=>{entered=resolve;});
  await page.route('**/api/learning/classroom/sessions/*/presentation',async route=>{commands++;const response=await route.fetch();entered();await gate;try{await route.fulfill({response});}catch{/* The client stopped waiting after the server had already committed. */}});
  await startUpgrade(page);for(let index=0;index<18;index++){await page.keyboard.press('Tab');expect(await page.evaluate(()=>Boolean(document.activeElement?.closest('[role="dialog"][aria-label="课堂设置"]')))).toBe(true);}
  await page.getByRole('button',{name:'关闭课堂设置',exact:true}).click();await expect(settings(page)).toHaveCount(0);expect(commands).toBe(0);expect((await saved(fixture)).presentation.version).toBe('legacy-v1');await expect(page.getByRole('button',{name:'课堂设置',exact:true})).toBeFocused();
  await openSettings(page);await settings(page).getByRole('button',{name:'确认更新字幕',exact:true}).click();await arrival;const oldSubtitle=await page.locator('.cl-subtitle').textContent();await page.getByRole('button',{name:'关闭课堂设置',exact:true}).click();release();await expect(settings(page)).toHaveCount(0);expect((await saved(fixture)).presentation.version).toBe('speech-v2');await page.waitForTimeout(200);await expect(page.locator('.cl-subtitle')).toHaveText(oldSubtitle!);
  await openSettings(page);await expect(settings(page).getByRole('alert')).toContainText('操作已停止');await settings(page).getByRole('button',{name:'读取已保存的字幕状态',exact:true}).click();await expect(settings(page).getByText('当前逐句节奏',{exact:true})).toBeVisible();await expect(settings(page).getByRole('alert')).toHaveCount(0);expect(commands).toBe(1);await page.keyboard.press('Escape');await expect(settings(page)).toHaveCount(0);await expect(page.getByRole('button',{name:'课堂设置',exact:true})).toBeFocused();
});

test('long protected tokens remain readable without widening the board or transcript on small screens',async({page})=>{
  test.setTimeout(60000);await enter(page,'long-token');for(const width of [1440,768,390]){await page.setViewportSize({width,height:width===390?844:1000});if(width===390)await page.getByRole('button',{name:'白板',exact:true}).click();await expect(page.locator('.cl-subtitle')).toContainText('https://example.com/');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);const box=await page.locator('.cl-subtitle').boundingBox();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(width+1);await screen(page,'long-token-'+width);}
});
