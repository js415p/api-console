import http from 'node:http';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrowserSession } from '../../src/browser/session.ts';
import { findLoginArea, LoginPanel, type PanelFrame } from '../../src/browser/loginPanel.ts';
import { runJob } from '../../src/agent/loop.ts';
import { LoginHub } from '../../src/server/loginHub.ts';
import { startServer, type LocalServer } from '../../src/server/index.ts';
import { startPortal, type Portal, type PortalOptions } from '../mock-sites/portal-basic/index.ts';
import { PANEL_ASSETS } from '../panel/page.ts';
import { expectNoSecret, MemoryKeyStore } from './harness.ts';

const launch = process.env.TEST_CHROME_PATH ? { executablePath: process.env.TEST_CHROME_PATH } : { channel: 'chrome' };
let viewer: Browser;       // 사용자가 콘솔을 보는 브라우저
let dir: string;
let session: BrowserSession; // 작업용 Chrome
let portal: Portal;
let server: LocalServer | undefined;
beforeAll(async () => { viewer = await chromium.launch(launch); });
afterAll(() => viewer.close());
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-console-panel-'));
  session = await BrowserSession.open({ profileDir: dir, headless: true, ...(launch.executablePath ? { executablePath: launch.executablePath } : {}) });
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  await session.close();
  await portal.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const openLogin = async (options: PortalOptions = {}) => {
  portal = await startPortal(options);
  await session.goto(`${portal.origin}/login`);
};
const until = async (check: () => boolean | Promise<boolean>, what = '조건') => {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`시간 초과: ${what}`);
};
const valueOf = (name: string) => session.page.inputValue(`[name=${name}]`);

/** 패널 그림에서 실제 입력란이 있는 위치(0~1) */
async function spot(name: string) {
  const area = await findLoginArea(session.page);
  const box = await session.page.locator(name).boundingBox();
  if (!area || !box) throw new Error('위치를 알 수 없습니다');
  return { x: (box.x + box.width / 2 - area.x) / area.width, y: (box.y + box.height / 2 - area.y) / area.height };
}
async function pressAt(page: Page, x: number, y: number) {
  const at = () => page.locator('#screen').boundingBox();
  // 확대하면 그림이 창보다 커질 수 있다. 사용자처럼 누를 곳이 보이게 스크롤한다.
  const first = await at();
  if (first) await page.evaluate(([left, top]) => window.scrollBy(left - innerWidth / 2, top - innerHeight / 2), [first.x + x * first.width, first.y + y * first.height] as const);
  const box = await at();
  if (!box) throw new Error('패널이 없습니다');
  await page.mouse.click(box.x + x * box.width, box.y + y * box.height);
}
async function press(page: Page, name: string) {
  const { x, y } = await spot(name);
  await pressAt(page, x, y);
}

/** 서버와 시험 화면을 켜고 로그인 대기를 시작한다 */
async function openPanel(viewport: { deviceScaleFactor?: number; zoom?: number } = {}) {
  const hub = new LoginHub(session);
  server = await startServer({ hub, assets: PANEL_ASSETS });
  const stop = new AbortController();
  const done = hub.handoff({ kind: 'login', id: 'w1', origin: portal.origin, mode: 'panel' }, stop.signal);
  const context = await viewer.newContext({ deviceScaleFactor: viewport.deviceScaleFactor ?? 1, viewport: { width: 900, height: 700 } });
  const page = await context.newPage();
  await page.goto(server.entryUrl);
  if (viewport.zoom) await page.evaluate((z) => { document.body.style.zoom = String(z); }, viewport.zoom);
  await page.locator('#screen[data-ready=true]').waitFor();
  return { hub, page, stop, done, finish: () => context.close() };
}

it('PANEL-01 패널로 아이디, 비밀번호, 보안문자를 넣으면 로그인되고 작업이 이어진다', async () => {
  portal = await startPortal({ captcha: true });
  const hub = new LoginHub(session);
  server = await startServer({ hub, assets: PANEL_ASSETS });
  const page = await (await viewer.newContext()).newPage();
  await page.goto(server.entryUrl);
  const requests: string[] = [];
  const logs: unknown[] = [];
  const kinds: string[] = [];
  let answer = '';
  const steps = [['click', '활용신청'], ['finish', '']];
  const job = runJob({
    request: '날씨', envName: 'K', browser: session, keyStore: new MemoryKeyStore(), panel: true, testOrigins: [portal.origin], pollMs: 100, settleMs: 100, log: (e) => logs.push(e),
    candidate: { name: 'a', provider: 'b', docsUrl: portal.docsUrl, issueSite: { name: 'p', origins: [portal.origin] }, cost: 'free', quota: null, approval: null, reason: 'r', evidenceUrls: [portal.docsUrl] },
    model: {
      next(request) {
        requests.push(JSON.stringify(request));
        const [name = '', label] = steps.shift() ?? [];
        const ref = Number(new RegExp(`\\[(\\d+)\\] 버튼 "${label}`).exec(request.prompt)?.[1]);
        return Promise.resolve({ toolCalls: [{ name, input: name === 'click' ? { ref, reason: '' } : { code: 'blocked', message: '' } }], text: '', usage: { inputTokens: 0, outputTokens: 0 } });
      },
    },
    gateway: {
      choose: () => Promise.resolve(null), ask: () => Promise.resolve(null), approve: () => Promise.resolve(true),
      handoff: (wait, signal) => {
        kinds.push(wait.kind === 'login' ? wait.mode : wait.kind);
        return hub.handoff(wait, signal);
      },
      notify: (text) => hub.notify(text),
    },
  });
  await page.locator('#screen[data-ready=true]').waitFor();
  expect(await page.locator('#origin').textContent()).toContain(portal.origin);

  // 한 번 틀리면 사이트의 알림을 패널에서 볼 수 있다
  await press(page, '[name=id]');
  await page.keyboard.type('틀린아이디');
  await page.keyboard.press('Enter');
  await until(() => portal.logins.length === 1, '틀린 로그인');
  await page.locator('#notice', { hasText: '틀렸습니다' }).waitFor();

  await until(async () => (await valueOf('id')) === '', '새 화면');
  await page.waitForTimeout(500);
  answer = portal.captchaAnswer();
  for (const [name, value] of [['[name=id]', portal.user.id], ['[name=pw]', portal.user.password], ['[name=captcha]', answer]] as const) {
    // 새 화면의 그림이 아직 오지 않았으면 패널은 오래된 그림을 누른 것을 버린다. 사용자처럼 다시 누른다.
    await until(async () => {
      await press(page, name);
      await page.waitForTimeout(100);
      return session.page.locator(name).evaluate((el) => el === document.activeElement);
    }, `${name} 선택`);
    await page.keyboard.insertText(value);
  }
  await until(async () => (await valueOf('captcha')) === answer, '보안문자 입력');
  await press(page, 'form button');
  const outcome = await job;
  expect(kinds).toEqual(['panel']);
  expect(portal.logins).toEqual([{ ok: false }, { ok: true }]);
  expect(requests.at(-1)).toContain('활용신청서');
  await page.locator('#screen[data-ready=false]').waitFor({ state: 'attached' });
  expectNoSecret(requests.join() + JSON.stringify([logs, outcome]), [portal.user.password, portal.user.id]);
  expect(requests.join()).not.toContain('틀렸습니다');
  // 보는 화면에도 입력이 남지 않는다
  expect(await page.locator('#keys').inputValue()).toBe('');
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).toBe('[{},{}]');
  await page.context().close();
});

it('PANEL-02 특수문자, 한글, 붙여넣기, 지우기, Tab, Enter가 실제 입력란에 그대로 들어간다', async () => {
  await openLogin();
  const { page, stop, finish } = await openPanel();
  await press(page, '[name=id]');
  await page.keyboard.type(`aZ9!@#$%^&*()_+-=[]{};':"\\|,.<>/?\`~`);
  await until(async () => (await valueOf('id')) === `aZ9!@#$%^&*()_+-=[]{};':"\\|,.<>/?\`~`, '특수문자');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await until(async () => (await valueOf('id')) === '', '전체 지우기');

  // 한글 입력기: 조합이 끝난 글자만 한 번 전달된다
  await page.evaluate(() => {
    const keys = document.querySelector<HTMLInputElement>('#keys');
    if (!keys) return;
    const fire = (type: string, data: string) => keys.dispatchEvent(new CompositionEvent(type, { data, bubbles: true }));
    fire('compositionstart', '');
    for (const part of ['ㅎ', '하', '한']) {
      keys.value = part;
      keys.dispatchEvent(new InputEvent('input', { data: part, isComposing: true, bubbles: true }));
    }
    fire('compositionend', '한');
    keys.dispatchEvent(new InputEvent('input', { data: '한', bubbles: true }));
  });
  await until(async () => (await valueOf('id')) === '한', '한글');
  await page.keyboard.type('x');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('y');
  await until(async () => (await valueOf('id')) === '한yx', '화살표');

  await page.keyboard.press('Tab');
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/plain', 'Pa st+한글/ê');
    document.querySelector('#keys')?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await until(async () => (await valueOf('pw')) === 'Pa st+한글/ê', '붙여넣기');
  await page.keyboard.press('Enter');
  await until(() => portal.logins.length === 1, 'Enter로 제출');
  stop.abort();
  await finish();
});

describe('PANEL-03 화면 배율이 달라도 누른 위치가 정확하다', () => {
  it.each([[1, 1], [1.25, 1.25], [2, 2], [1, 0.5]])('배율 %s, 확대 %s', async (deviceScaleFactor, zoom) => {
    await openLogin({ captcha: true });
    const { page, stop, finish } = await openPanel({ deviceScaleFactor, zoom });
    for (const name of ['captcha', 'pw', 'id']) {
      await press(page, `[name=${name}]`);
      await until(() => session.page.evaluate((n) => (document.activeElement as HTMLInputElement | null)?.name === n, name), `${name} 선택`);
    }
    // 네 귀퉁이 근처와 가운데에서 실제로 눌린 좌표를 본다. 브라우저는 마우스 좌표를 정수로 버리므로
    // 보는 쪽 1픽셀(확대에 따라 달라짐)과 작업용 Chrome 쪽 1픽셀까지는 어긋날 수 있다.
    const slack = 1 + 1 / zoom;
    await session.page.evaluate(() => {
      const hits: number[][] = [];
      Object.assign(window, { hits });
      window.addEventListener('mousedown', (e) => { hits.push([e.clientX, e.clientY]); e.preventDefault(); e.stopPropagation(); }, true);
      window.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); }, true);
    });
    const area = await findLoginArea(session.page);
    if (!area) throw new Error('영역 없음');
    const points = [[0.03, 0.05], [0.97, 0.05], [0.5, 0.5], [0.03, 0.95], [0.97, 0.95]] as const;
    for (const [i, [x, y]] of points.entries()) {
      await pressAt(page, x, y);
      const hit = async () => (await session.page.evaluate(() => (window as unknown as { hits: number[][] }).hits))[i];
      await until(async () => (await hit()) !== undefined, `${i}번째 클릭`);
      const [hx = 0, hy = 0] = (await hit()) ?? [];
      expect(Math.abs(hx - (area.x + x * area.width)), `가로 ${x}`).toBeLessThanOrEqual(slack);
      expect(Math.abs(hy - (area.y + y * area.height)), `세로 ${y}`).toBeLessThanOrEqual(slack);
    }
    stop.abort();
    await finish();
  });
});

it('PANEL-04 로그인 영역 밖은 그림에 들어가지 않는다', async () => {
  await openLogin({ captcha: true });
  const frames: PanelFrame[] = [];
  const panel = new LoginPanel(session, (f) => { if (f) frames.push(f); });
  panel.start();
  await until(() => frames.length > 0, '첫 그림');
  const area = await findLoginArea(session.page);
  for (const id of ['#outside', '#below', 'h1']) {
    const box = await session.page.locator(id).boundingBox();
    if (!area || !box) throw new Error('위치 없음');
    expect(box.y + box.height <= area.y || box.y >= area.y + area.height, id).toBe(true);
  }
  // 바깥 글자를 바꿔도 그림은 한 점도 달라지지 않고, 안쪽을 바꾸면 달라진다
  const before = frames.at(-1)?.image;
  await session.page.evaluate(() => { for (const el of document.querySelectorAll('#outside,#below,h1')) (el as HTMLElement).style.background = 'red'; });
  await new Promise((r) => setTimeout(r, 800));
  expect(frames.at(-1)?.image).toBe(before);
  await session.page.fill('[name=id]', '안쪽');
  await until(() => frames.at(-1)?.image !== before, '안쪽 변화');
  await panel.stop();
});

describe('PANEL-05 로그인 영역을 확실히 찾지 못하면 Chrome 창으로 넘긴다', () => {
  it.each(['bare', 'signup', 'covered'] as const)('%s', async (loginLayout) => {
    await openLogin({ loginLayout });
    expect(await findLoginArea(session.page)).toBeNull();
  });
  it('form이 없어도 묶음이 분명하면 찾는다', async () => {
    await openLogin({ loginLayout: 'plain-div' });
    const area = await findLoginArea(session.page);
    const box = await session.page.locator('#box').boundingBox();
    expect(area?.height).toBeLessThanOrEqual((box?.height ?? 0) + 1);
  });
  it('도중에 영역이 사라지면 패널을 닫고 창으로 안내한다', async () => {
    await openLogin();
    const { page, stop, finish } = await openPanel();
    await session.page.evaluate(() => document.querySelector('form')?.replaceWith(Object.assign(document.createElement('p'), { textContent: '점검 중' })));
    await page.locator('#guide', { hasText: 'Chrome 창' }).waitFor();
    expect(await page.locator('#screen').getAttribute('data-ready')).toBe('false');
    stop.abort();
    await finish();
  });
});

describe('PANEL-06 로그인 대기가 아니면 입력을 버린다', () => {
  it('대기가 끝난 뒤, 다른 대기의 번호, 지난 그림의 위치', async () => {
    await openLogin();
    const { hub, page, stop, finish } = await openPanel();
    await press(page, '[name=id]');
    await until(() => session.page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.name === 'id'), '선택');
    await hub.receive({ type: 'login.text', waitId: '다른 대기', text: 'A' });
    // 그림을 본 뒤 화면이 움직였다면 엉뚱한 곳을 누르지 않는다
    const at = await spot('[name=pw]');
    const frameId = Number(await page.locator('#screen').getAttribute('data-frame'));
    await session.page.evaluate(() => { document.querySelector('form')?.prepend(Object.assign(document.createElement('div'), { style: 'height:60px' })); });
    await hub.receive({ type: 'login.pointer', waitId: 'w1', frameId, ...at });
    expect(await session.page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.name)).toBe('id');
    stop.abort();
    await page.locator('#screen[data-ready=false]').waitFor({ state: 'attached' });
    await hub.receive({ type: 'login.text', waitId: 'w1', text: 'B' });
    await hub.receive({ type: 'login.key', waitId: 'w1', key: 'Enter' });
    expect(await valueOf('id')).toBe('');
    expect(portal.logins).toEqual([]);
    await finish();
  });
  it('로그인 영역 밖에 있는 입력란에는 쓰지 않는다', async () => {
    await openLogin();
    const { hub, stop, finish } = await openPanel();
    await session.page.evaluate(() => { document.body.append(Object.assign(document.createElement('input'), { id: 'other' })); document.querySelector<HTMLElement>('#other')?.focus(); });
    await hub.receive({ type: 'login.text', waitId: 'w1', text: 'A' });
    expect(await session.page.inputValue('#other')).toBe('');
    stop.abort();
    await finish();
  });
});

describe('SAFE-12 로컬 서버 접속 검사', () => {
  const call = (url: string, headers: Record<string, string>, upgrade = false) =>
    new Promise<number>((resolve, reject) => {
      const req = http.get(url, { headers: { ...headers, ...(upgrade ? { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' } : {}) } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on('upgrade', (_, socket) => { socket.destroy(); resolve(101); });
      req.on('error', reject);
    });
  it('토큰, Host, Origin 중 하나라도 틀리면 HTTP와 WebSocket 모두 거절한다', async () => {
    portal = await startPortal();
    server = await startServer({ hub: new LoginHub(session), assets: PANEL_ASSETS });
    const { origin, entryUrl } = server;
    const entry = await fetch(entryUrl, { redirect: 'manual' });
    expect(entry.status).toBe(302);
    expect(entry.headers.get('location')).toBe('/');
    const set = entry.headers.get('set-cookie') ?? '';
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Strict/i);
    const cookie = set.split(';')[0] ?? '';
    const ws = `${origin}/ws`;
    expect(await call(origin, { cookie })).toBe(200);
    expect(await call(ws, { cookie, origin }, true)).toBe(101);

    const evil = 'http://evil.example';
    expect(await call(origin, {})).toBe(403);
    expect(await call(`${origin}/?token=wrong`, {})).toBe(403);
    expect(await call(origin, { cookie, host: 'evil.example' })).toBe(403);
    expect(await call(origin, { cookie, origin: evil })).toBe(403);
    expect(await call(ws, { origin }, true)).toBe(403);
    expect(await call(ws, { cookie, origin: evil }, true)).toBe(403);
    expect(await call(ws, { cookie }, true)).toBe(403); // Origin 없는 WebSocket
    expect(await call(ws, { cookie, origin, host: 'evil.example' }, true)).toBe(403);
    expect(await call(`${origin}/없는경로`, {})).toBe(403);
    const headers = (await fetch(origin, { headers: { cookie } })).headers;
    expect(headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(headers.get('access-control-allow-origin')).toBeNull();
    expect(headers.get('cache-control')).toBe('no-store');
  });
});
