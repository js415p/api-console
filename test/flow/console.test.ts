import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AiProvider } from '../../src/agent/aiSettings.ts';
import { ModelSetupError, type ModelClient } from '../../src/agent/model.ts';
import { findLoginArea } from '../../src/browser/loginPanel.ts';
import { loadAssets, startConsole, type RunningConsole } from '../../src/server/console.ts';
import type { Assets } from '../../src/server/index.ts';
import { startDocsMixed, type DocsMixed } from '../mock-sites/docs-mixed/index.ts';
import { fakeGithub, SAMPLE_REPO, type FakeGithub } from '../demo/github.ts';
import { createDemoModel, createDemoSearch } from '../demo/model.ts';
import { startPortal, type Portal, type PortalOptions } from '../mock-sites/portal-basic/index.ts';
import { expectNoSecret, MemoryKeyStore } from './harness.ts';

const launch = process.env.TEST_CHROME_PATH ? { executablePath: process.env.TEST_CHROME_PATH } : { channel: 'chrome' };
const AI_KEY = 'sk-ant-fake-abcdef123456';
let assets: Assets;
let viewer: Browser;
let dir: string;
let portal: Portal;
let docs: DocsMixed;
let github: FakeGithub;
let app: RunningConsole;
let keys: MemoryKeyStore;
let context: BrowserContext;
let page: Page;
let bodies: string[];   // 화면이 받은 모든 HTTP 응답

beforeAll(async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-console-web-'));
  await build({ configFile: path.join(import.meta.dirname, '../../web/vite.config.ts'), logLevel: 'error', build: { outDir } });
  assets = loadAssets(outDir);
  fs.rmSync(outDir, { recursive: true, force: true });
  viewer = await chromium.launch(launch);
}, 60_000);
afterAll(() => viewer.close());
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-console-e2e-'));
  keys = new MemoryKeyStore();
  bodies = [];
});
afterEach(async () => {
  await context.close();
  await app.close();
  await portal.close();
  await docs.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

async function boot(options: { portal?: PortalOptions; model?: ModelClient; ready?: boolean; services?: string[]; settleMs?: number } = {}) {
  portal = await startPortal(options.portal);
  docs = await startDocsMixed();
  github = fakeGithub({ 'me/walk': SAMPLE_REPO, 'me/private-app': { ...SAMPLE_REPO, private: true, files: { 'README.md': '# 비밀 앱\n\n아직 공개하지 않은 앱입니다.' } } });
  const provider: AiProvider = {
    label: '시험용', keyPage: 'https://example.com', defaultModel: 'm', models: [{ id: 'm', label: '기본 모델' }, { id: 'm2', label: '빠른 모델' }], create: () => options.model ?? createDemoModel(),
    search: () => createDemoSearch(() => [{ title: '모의 단기예보', url: portal.docsUrl, snippet: '날씨 예보. 비용 무료' }, { title: '모의 대기오염정보', url: docs.url('/air'), snippet: '미세먼지. 비용 무료' }]),
    verify: ({ apiKey }) => (apiKey === AI_KEY ? Promise.resolve() : Promise.reject(new ModelSetupError('키가 맞지 않습니다.'))),
  };
  app = await startConsole({
    dataDir: path.join(dir, 'data'), keyStore: keys, assets, providers: { anthropic: provider }, browser: { headless: true, ...(launch.executablePath ? launch : {}) },
    run: { testOrigins: [portal.origin, docs.origin], pollMs: 100, settleMs: options.settleMs ?? 100, retryMs: 10 }, githubFetch: github.fetch,
  });
  if (options.ready !== false) {
    app.settings.agree();
    await app.settings.save({ apiKey: AI_KEY });
  }
  for (const name of options.services ?? ['날씨 앱']) app.manager.addService({ name, description: `${name}을 만듭니다` });
  await open();
}
async function open() {
  context = await viewer.newContext({ viewport: { width: 1280, height: 900 } });
  page = await context.newPage();
  page.on('response', (r) => void r.text().then((t) => bodies.push(t), () => {}));
  await page.goto(app.entryUrl);
}
const button = (name: string | RegExp, exact = false) => page.getByRole('button', { name, exact });
async function typeDocs() {
  if (!(await page.getByLabel('공식 문서 주소').isVisible())) await page.getByText('공식 문서 주소를 알고 있어요').click();
  await page.getByLabel('공식 문서 주소').fill(portal.docsUrl);
}
async function request(name = '모의 단기예보') {
  await page.getByLabel('필요한 API').fill(name);
  await typeDocs();
  await button('발급 요청').click();
}
const docket = (kind: string) => page.locator(`.docket[data-kind=${kind}]`);
async function until(check: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 150; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`시간 초과: ${what}`);
}
async function loginInPanel() {
  await page.locator('#screen[data-ready=true]').waitFor();
  const session = app.browser();
  if (!session) throw new Error('작업용 Chrome이 없습니다');
  for (const [name, value] of [['id', portal.user.id], ['pw', portal.user.password]] as const) {
    const [area, box, screen] = [await findLoginArea(session.page), await session.page.locator(`[name=${name}]`).boundingBox(), await page.locator('#screen').boundingBox()];
    if (!area || !box || !screen) throw new Error('위치를 알 수 없습니다');
    await page.mouse.click(screen.x + ((box.x + box.width / 2 - area.x) / area.width) * screen.width, screen.y + ((box.y + box.height / 2 - area.y) / area.height) * screen.height);
    await page.keyboard.insertText(value);
    await until(async () => (await session.page.inputValue(`[name=${name}]`)) === value, `${name} 입력`);
  }
  await page.keyboard.press('Enter');
}
const SUBMIT = '동의하고 "신청하기" 누르기';
/** 신청서 제출 승인까지 간다. 그 전에 할 일은 로그인뿐이다 */
async function toSubmit() {
  await request();
  await loginInPanel();
  await docket('approval').filter({ hasText: '신청하기' }).waitFor();
}
async function toConnected() {
  await toSubmit();
  await button(SUBMIT).click();
  await page.locator('.connection .status.ok').waitFor();
}

it('E2E-01 서비스 추가부터 연결까지 페이지 이동 없이 한 화면에서 끝난다', async () => {
  await boot({ services: [] });
  let loads = 0;
  page.on('load', () => { loads++; });
  await button('서비스 추가').last().click();
  // 이름과 설명을 적지 않는다. 저장소를 읽어 정한다
  await page.getByLabel('GitHub 저장소 주소').fill('https://github.com/me/walk');
  await button('추가', true).click();
  await page.getByRole('heading', { name: '산책 도우미', level: 1 }).waitFor();
  await typeDocs();
  // 요청하기 전에 발급 사이트의 실제 출처를 보여준다
  await page.locator('#site .origin', { hasText: portal.origin }).waitFor();
  expect(portal.requests).toEqual([]);
  await request();
  await loginInPanel();
  const submit = docket('approval').filter({ hasText: '신청하기' });
  await submit.waitFor();
  expect(await submit.locator('dl').innerText()).toMatch(/활용목적\s+비 소식과 미세먼지를 보고 산책하기 좋은 시간을 알려 주는 개인용 웹 앱입니다/);
  expect(await submit.locator('.consents').innerText()).toContain('이용허락범위에 동의합니다');
  expect(await submit.locator('.note').innerText()).toContain('에이전트의 설명');
  // Enter로 실수로 승인하지 않게 초점을 옮기지 않는다
  expect(await page.evaluate(() => document.activeElement?.closest('.docket')?.getAttribute('data-kind') ?? '없음')).toBe('없음');
  // 요청한 뒤에 누른 것은 로그인과 이 버튼뿐이다
  await button(SUBMIT).click();
  await page.locator('.connection .status.ok', { hasText: '정상' }).waitFor();
  expect(portal.applications).toHaveLength(1);
  expect([...keys.saved.values()]).toContain(portal.key);
  expect(loads).toBe(0);
  const all = bodies.join('\n') + fs.readFileSync(path.join(dir, 'data', 'state.json'), 'utf8') + (await page.content());
  expectNoSecret(all, [portal.key, portal.user.password, AI_KEY]);
});

it('E2E-03 서비스를 오가도 API가 섞이지 않는다', async () => {
  await boot({ services: ['날씨 앱', '맛집 지도'] });
  await toConnected();
  await button('맛집 지도').click();
  await page.getByRole('heading', { level: 1, name: '맛집 지도' }).waitFor();
  await page.getByText('아직 연결된 API가 없습니다').waitFor();
  expect(await page.locator('.connection, .job').count()).toBe(0);
  await button('날씨 앱').click();
  await page.locator('.connection', { hasText: '모의 단기예보' }).waitFor();
});

it('E2E-04, SAFE-13 승인 대기 중 새로고침해도 같은 대기가 나오고, 지난 번호로는 승인할 수 없다', async () => {
  await boot();
  await toSubmit();
  const job = app.manager.jobs()[0];
  const waitId = job?.wait?.id ?? '';
  await page.reload();
  await docket('approval').filter({ hasText: '신청하기' }).waitFor();
  expect(app.manager.jobs()[0]?.wait?.id).toBe(waitId);

  const respond = (id: string, value: unknown) => page.evaluate(async ([url, body]) => (await fetch(url ?? '', { method: 'POST', headers: { 'content-type': 'application/json' }, body: body ?? '' })).status,
    [`/api/jobs/${job?.id}/respond`, JSON.stringify({ waitId: id, value })]);
  expect(await respond('지난-번호', true)).toBe(409);
  expect(await respond(waitId, 'yes')).toBe(400);   // 형식이 다르면 승인으로 보지 않는다
  expect(portal.applications).toEqual([]);
  expect(await respond(waitId, false)).toBe(200);
  expect(await respond(waitId, true)).toBe(409);    // 이미 거절한 것을 뒤집을 수 없다
  await page.getByText('승인하지 않아 신청을 멈췄습니다').waitFor();
  expect(portal.applications).toEqual([]);
});

it('E2E-05 키는 누를 때만 보이고, .env로 내보내며 기존 값은 확인받고 바꾼다', async () => {
  await boot();
  await toConnected();
  const row = page.locator('.connection');
  expect(await row.locator('.value').innerText()).toBe(`${portal.key.slice(0, 4)}••••`);
  expectNoSecret(bodies.join('\n') + (await page.content()), [portal.key]);
  await button('키 보기').click();
  await row.locator('.value', { hasText: portal.key }).waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await until(async () => !(await page.content()).includes(portal.key), '다시 가림');

  const project = path.join(dir, 'my app');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, '.env'), 'A=1\n');
  const envName = app.manager.connections(app.manager.services()[0]?.id ?? '')[0]?.envName ?? '';
  const send = async () => {
    await button('.env로 내보내기').click();
    await page.getByLabel(/전체 경로/).fill(project);
    await button('내보내기', true).click();
  };
  await send();
  await page.getByText('내보냈습니다').waitFor();
  await button('닫기').click();
  expect(fs.readFileSync(path.join(project, '.env'), 'utf8')).toBe(`A=1\n${envName}=${portal.key}\n`);
  expect(fs.readFileSync(path.join(project, '.gitignore'), 'utf8')).toBe('.env\n');
  fs.writeFileSync(path.join(project, '.env'), `${envName}=old\n`);
  await send();
  await page.getByText('이미 있습니다. 새 키로 바꿀까요?').waitFor();
  expect(fs.readFileSync(path.join(project, '.env'), 'utf8')).toBe(`${envName}=old\n`);
  await button('기존 값 바꾸기').click();
  await page.getByText('내보냈습니다').waitFor();
  expect(fs.readFileSync(path.join(project, '.env'), 'utf8')).toBe(`${envName}=${portal.key}\n`);
  await button('닫기').click();

  // .env가 아닌 파일은 덮어쓰지 않는다
  await button('.env로 내보내기').click();
  await page.getByLabel(/전체 경로/).fill(path.join(project, 'main.js'));
  await button('내보내기', true).click();
  await page.locator('dialog .error').waitFor();
  expect(fs.existsSync(path.join(project, 'main.js'))).toBe(false);
  await page.keyboard.press('Escape');

  // 테스트 호출을 다시 할 수 있고, 활성화 대기를 오류와 구분한다
  portal.inactiveKey = true;
  await button('테스트 호출').click();
  await row.locator('.status', { hasText: '활성화 대기' }).waitFor();
  portal.inactiveKey = false;
  await button('테스트 호출').click();
  await row.locator('.status', { hasText: '정상' }).waitFor();

  // 서비스를 지우면 함께 지워지는 키를 알리고, 보안 저장소에서도 지운다
  await button('삭제', true).click();
  await page.locator('dialog', { hasText: envName }).waitFor();
  await button('키와 함께 삭제').click();
  await page.getByText('만들고 있는 서비스를 추가하세요').waitFor();
  expect([...keys.saved.values()]).toEqual([AI_KEY]);
});

it('SAFE-14 에이전트나 웹에서 온 글은 일반 글자로 보인다', async () => {
  const evil = '<img src=x onerror="window.hacked=1"><script>window.hacked=1</script>';
  const steps: [string, Record<string, unknown>][] = [
    ['open_url', { url: `javascript:window.hacked=1//${evil}` }], ['ask_user', { question: `${evil} javascript:alert(1)` }], ['finish', { code: 'blocked', message: evil }],
  ];
  await boot({ model: { next: () => Promise.resolve({ toolCalls: steps.splice(0, 1).map(([name, input]) => ({ name, input })), text: '', usage: { inputTokens: 0, outputTokens: 0 } }) } });
  await request(evil);
  await docket('question').getByText(evil).waitFor();
  await page.getByLabel(/onerror/).fill('답');
  await button('보내기').click();
  await page.locator('.result', { hasText: evil }).waitFor();
  await page.locator('.log li', { hasText: 'onerror' }).first().waitFor();
  expect(await page.evaluate(() => (window as unknown as { hacked?: number }).hacked)).toBeUndefined();
  expect(await page.locator('main img, main script, a[href^="javascript"]').count()).toBe(0);
});

describe('처음 쓸 때', () => {
  it('안내에 동의하고 AI 키를 등록해야 시작할 수 있다', async () => {
    await boot({ ready: false });
    await page.getByText('이름, 아이디, 소속은 전송될 수 있습니다.').waitFor();
    const start = () => page.evaluate(async (docsUrl) => {
      const [service] = (await (await fetch('/api/services')).json()) as { id: string }[];
      const r = await fetch(`/api/services/${service?.id}/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ request: 'a', docsUrl }) });
      return ((await r.json()) as { code?: string }).code;
    }, portal.docsUrl);
    expect(await start()).toBe('no_consent');
    await button('확인했고 동의합니다').click();
    await until(async () => (await start()) === 'no_ai_key', '동의 저장');

    await button('설정에서 등록').click();
    await page.getByLabel(/API 키/).fill('sk-ant-wrong');
    await button('확인하고 등록').click();
    await page.getByText('키가 맞지 않습니다.').waitFor();
    expect(keys.saved.size).toBe(0);
    await page.getByLabel(/API 키/).fill(AI_KEY);
    await button('확인하고 등록').click();
    await page.getByText('키를 확인하고 등록했습니다.').waitFor();
    expect(await page.getByLabel(/API 키/).inputValue()).toBe('');
    await page.reload();
    await page.locator('.status.ok', { hasText: '등록됨' }).waitFor();
    await page.getByLabel('모델', { exact: true }).selectOption({ label: '빠른 모델' });
    await page.getByText('모델을 바꿨습니다').waitFor();
    await page.reload();
    await until(async () => (await page.getByLabel('모델', { exact: true }).inputValue()) === 'm2', '모델 저장');
    expectNoSecret(bodies.join('\n') + (await page.content()) + fs.readFileSync(path.join(dir, 'data', 'settings.json'), 'utf8'), [AI_KEY]);
    await button('등록한 키 지우기').click();
    await page.getByText('등록 안 됨').waitFor();
    expect(keys.saved.size).toBe(0);
  });

  it('화면에서 사이트를 확인하지 않은 요청은 따로 확정받고, 다른 사이트를 보여준 요청은 거절한다', async () => {
    await boot();
    const start = (site?: string) => page.evaluate(async ([docsUrl, shown]) => {
      const [service] = (await (await fetch('/api/services')).json()) as { id: string }[];
      return (await fetch(`/api/services/${service?.id}/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ request: 'a', docsUrl, ...(shown ? { site: shown } : {}) }) })).status;
    }, [portal.docsUrl, site ?? '']);
    expect(await start('https://www.data.go.kr')).toBe(400);
    expect(await start()).toBe(200);
    await docket('choice').locator('.origin', { hasText: portal.origin }).waitFor();
    await button('그만두기').click();
    await page.getByText('발급 사이트를 확정하지 않아').waitFor();
    expect(portal.requests).toEqual([]);
    expect(await page.locator('.connection').count()).toBe(0);
  });
});

it('콘솔을 껐다 켜면 진행하던 작업을 이어서 할 수 있고, 승인은 새로 받는다', async () => {
  await boot();
  await toSubmit();
  await context.close();
  await app.close();
  const old = portal;
  const provider: AiProvider = { label: '시험용', keyPage: 'https://example.com', defaultModel: 'm', models: [{ id: 'm', label: '기본 모델' }, { id: 'm2', label: '빠른 모델' }], create: () => createDemoModel(), search: () => createDemoSearch(() => []), verify: () => Promise.resolve() };
  app = await startConsole({
    dataDir: path.join(dir, 'data'), keyStore: keys, assets, providers: { anthropic: provider }, browser: { headless: true, ...(launch.executablePath ? launch : {}) },
    run: { testOrigins: [old.origin], pollMs: 100, settleMs: 100 },
  });
  await open();
  await page.locator('.status', { hasText: '일시 중지' }).waitFor();
  expect(old.applications).toEqual([]);
  await button('이어서 진행').click();
  // 어디까지 했는지 모르므로 신청서를 여는 버튼도 다시 묻는다
  await button('"활용신청" 누르기').waitFor();
  await button('중단', true).click();
  await page.locator('.status', { hasText: '중단함' }).waitFor();
  expect(old.applications).toEqual([]);
});

it('키보드만으로 요청하고 중단할 수 있다', async () => {
  await boot();
  await page.getByLabel('필요한 API').focus();
  await page.keyboard.type('모의 단기예보');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.type(portal.docsUrl);
  await page.keyboard.press('Enter');
  await docket('login').waitFor();
  await button('작업 중단').focus();
  await page.keyboard.press('Enter');
  await page.locator('.status', { hasText: '중단함' }).waitFor();
});

it('작업용 Chrome 창이 닫히면 답을 기다리지 않고 바로 일시 중지하고, 창을 다시 열어 이어간다', async () => {
  await boot();
  await toSubmit();
  expect(await page.title()).toContain('내 차례');
  await app.browser()?.close();
  await page.locator('.status', { hasText: '일시 중지' }).waitFor({ timeout: 5000 });
  await page.getByText('작업용 Chrome 창이 닫혀').waitFor();
  expect(await docket('approval').count()).toBe(0);
  expect(await page.title()).toBe('API 콘솔');

  await button('이어서 진행').click();
  await button('"활용신청" 누르기').click();
  await loginInPanel();
  await button(SUBMIT).click();
  await page.locator('.connection .status.ok').waitFor();
  expect(portal.applications).toHaveLength(1);
});

describe('사용자가 콘솔 대신 Chrome 창에서 직접 진행해도 멈추지 않는다', () => {
  const chrome = () => {
    const session = app.browser();
    if (!session) throw new Error('작업용 Chrome이 없습니다');
    return session.page;
  };
  it('신청서를 직접 제출하면 지난 승인을 거두고 키 찾기로 넘어간다', async () => {
    await boot();
    await toSubmit();
    await chrome().click('text=신청하기');
    // 콘솔에서 아무것도 누르지 않아도 끝까지 간다
    await page.locator('.connection .status.ok').waitFor();
    expect(portal.applications).toHaveLength(1);
  });
  it('사이트 확인창을 Chrome에서 직접 눌러도 이어간다', async () => {
    await boot({ portal: { confirmText: '활용신청하시겠습니까?' }, settleMs: 1500 });
    await request();
    await until(() => app.browser()?.url === portal.docsUrl, '문서 열기');
    const cdp = await chrome().context().newCDPSession(chrome());
    await cdp.send('Page.enable');
    await button('확인창 수락').waitFor();
    // 사용자가 Chrome의 확인 버튼을 누른 것과 같다
    await cdp.send('Page.handleJavaScriptDialog', { accept: true });
    await page.locator('#screen[data-ready=true]').waitFor({ timeout: 10_000 });
    expect(await docket('approval').count()).toBe(0);
  });
});

it('문장만 적으면 후보를 보여주고, 한 번 고른 뒤 로그인과 제출 승인만으로 연결된다', async () => {
  await boot();
  await page.getByLabel('필요한 API').fill('날씨 예보가 필요해');
  await button('발급 요청').click();
  await docket('choice').waitFor();
  const text = await docket('choice').innerText();
  for (const shown of ['모의 단기예보', '모의 기관', portal.origin, portal.docsUrl, '무료', '하루 10,000건', '자동', '가정']) expect(text).toContain(shown);
  expect(portal.requests.filter((r) => r.method === 'POST')).toEqual([]);
  await button('이 API로 진행').click();
  await loginInPanel();
  await button(SUBMIT).click();
  await page.locator('.connection .status.ok').waitFor();
  expect(await page.locator('.connection').innerText()).toContain('모의 기관');
  expect(portal.applications).toHaveLength(1);
});

it('E2E-02 추천은 누르기 전에는 작업을 만들지 않고, 숨기면 다시 나오지 않으며, 연결한 것은 빠진다', async () => {
  await boot();
  const items = page.locator('.recommendation');
  await button('추천 받기').click();
  await items.nth(1).waitFor();
  expect(await items.count()).toBe(2);
  expect(await items.first().innerText()).toMatch(/모의 단기예보[\s\S]*보여줄 수 있습니다/);
  expect(app.manager.jobs()).toEqual([]);
  expect(portal.requests).toEqual([]);
  await items.nth(1).getByRole('button', { name: '숨기기' }).click();
  await until(async () => (await items.count()) === 1, '숨김');
  await button('다시 추천 받기').click();
  await until(async () => (await items.count()) === 1 && (await button('다시 추천 받기').isEnabled()), '다시 추천');
  await page.reload();
  await items.first().waitFor();
  await items.first().getByRole('button', { name: '발급 요청' }).click();
  await docket('choice').waitFor();
  expect(app.manager.jobs()).toHaveLength(1);
  await button('이 API로 진행').click();
  await until(async () => (await items.count()) === 0, '연결 중인 API는 추천에서 빠짐');
  await button('작업 중단').first().click();
});

it('추천받을 AI 키가 없으면 무엇을 해야 하는지 알린다', async () => {
  await boot({ ready: false });
  app.settings.agree();
  await button('추천 받기').click();
  await page.locator('[aria-labelledby=recommended] .error', { hasText: '본인의 AI 키가 필요합니다' }).waitFor();
});

it('비공개 저장소는 GitHub를 연결하면 목록에서 고르고, 같은 저장소를 두 번 연결하지 않으며, 다시 읽을 수 있다', async () => {
  await boot({ services: [] });
  await button('서비스 추가').last().click();
  await page.getByLabel('GitHub 저장소 주소').fill('me/private-app');
  await button('추가', true).click();
  await page.getByText('비공개 저장소라면 GitHub를 먼저 연결해 주세요').waitFor();
  await page.getByText('비공개 저장소인가요?').click();
  await page.getByLabel('GitHub 토큰').fill('github_pat_fake');
  await button('GitHub 연결').click();
  await page.getByLabel('내 저장소').selectOption('me/private-app');
  await page.getByLabel('또는 저장소 주소').fill('');
  await button('추가', true).click();
  await page.getByRole('heading', { name: '비밀 앱', level: 1 }).waitFor();
  await page.getByText('아직 공개하지 않은 앱입니다.').waitFor();
  await button('저장소 다시 읽기').click();
  await until(async () => await button('저장소 다시 읽기').isEnabled(), '다시 읽기');
  await button('서비스 추가').click();
  await page.getByLabel('내 저장소').selectOption('me/private-app');
  await button('추가', true).click();
  await page.getByText('이미 "비밀 앱" 서비스에 연결한 저장소입니다').waitFor();
  expect(app.manager.services()).toMatchObject([{ name: '비밀 앱', repo: { fullName: 'me/private-app', private: true } }]);
  expectNoSecret(bodies.join('\n') + (await page.content()) + fs.readFileSync(path.join(dir, 'data', 'state.json'), 'utf8'), ['github_pat_fake']);
});

it('저장소 없이 만들었던 서비스에도 저장소를 연결할 수 있고, 이름은 그대로 둔다', async () => {
  await boot();
  await button('GitHub 저장소 연결').click();
  await page.getByLabel('GitHub 저장소 주소').fill('me/walk');
  await button('연결', true).click();
  await page.getByText('산책하기 좋은 시간을 알려 주는 개인용 웹 앱입니다').waitFor();
  expect(app.manager.services()).toMatchObject([{ name: '날씨 앱', repo: { fullName: 'me/walk' } }]);
});

it('SVC-3 서비스 이름과 설명을 고치고, 취소하면 그대로 둔다', async () => {
  await boot();
  const edit = async (name: string, description: string) => {
    await button('수정', true).click();
    await page.getByLabel('이름').fill(name);
    await page.getByLabel('무엇을 만들고 있나요?').fill(description);
  };
  await edit('버릴 이름', '버릴 설명');
  await button('취소', true).click();
  await page.locator('dialog').waitFor({ state: 'detached' });
  expect(app.manager.services()).toMatchObject([{ name: '날씨 앱', description: '날씨 앱을 만듭니다' }]);
  await edit('우산 알리미', '비가 오면 우산을 챙기라고 알려 주는 앱');
  await button('저장', true).click();
  await page.getByRole('heading', { name: '우산 알리미', level: 1 }).waitFor();
  expect(app.manager.services()).toMatchObject([{ name: '우산 알리미', description: '비가 오면 우산을 챙기라고 알려 주는 앱' }]);
});

it('좁은 화면에서는 서비스 목록을 접고, 사용자 패널을 기록 위에 두며, 가로로 넘치지 않는다', async () => {
  await boot();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole('heading', { name: '날씨 앱', level: 1 }).waitFor();
  expect(await button('서비스 추가').isVisible()).toBe(false);
  await request();
  await docket('login').waitFor();
  const [panel, log] = [await docket('login').boundingBox(), await page.locator('.log').boundingBox()];
  if (!panel || !log) throw new Error('위치를 알 수 없습니다');
  expect(panel.y + panel.height).toBeLessThanOrEqual(log.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});
