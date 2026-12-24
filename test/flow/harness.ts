import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { expect } from 'vitest';
import { runJob, type JobOutcome, type RunJobOptions } from '../../src/agent/loop.ts';
import type { ModelClient, ModelRequest } from '../../src/agent/model.ts';
import { BrowserSession } from '../../src/browser/session.ts';
import type { KeyStore } from '../../src/secrets/keyStore.ts';
import type { UserGateway, UserWait } from '../../src/shared/types.ts';
import type { Portal } from '../mock-sites/portal-basic/index.ts';

type Approval = Extract<UserWait, { kind: 'approval' }>;
type Handoff = Extract<UserWait, { kind: 'login' | 'takeover' }>;

/** 도구 호출 하나. find는 최신 화면에서 요소 이름으로 번호를 찾는다. */
export type Step = [tool: string, input?: Record<string, unknown> & { find?: string }] | ((page: string) => [string, Record<string, unknown>]);

export class MemoryKeyStore implements KeyStore {
  readonly saved = new Map<string, string>();
  save(ref: string, value: string) { this.saved.set(ref, value); return Promise.resolve(); }
  read(ref: string) { return Promise.resolve(this.saved.get(ref) ?? null); }
  delete(ref: string) { this.saved.delete(ref); return Promise.resolve(); }
}

export interface Scenario {
  portal: Portal;
  script: Step[];
  approve?: (wait: Approval, page: Page) => boolean | Promise<boolean>;
  ask?: (question: string) => string | null;
  /** 사람이 브라우저에서 직접 하는 일. 기본은 바른 정보로 로그인 */
  handoff?: (wait: Handoff, page: Page) => Promise<'done' | 'cancelled' | void>;
  run?: Partial<RunJobOptions>;
}

export interface ScenarioResult {
  outcome: JobOutcome;
  approvals: Approval[];
  handoffs: Handoff[];
  requests: string[];        // 모델에 보낸 요청 원문
  logs: string;
  store: MemoryKeyStore;
  lastPage: string;
  pageUrl: string;
}

export async function login(page: Page, portal: Portal, captcha = portal.captchaAnswer()) {
  await page.fill('[name=id]', portal.user.id);
  await page.fill('[name=pw]', portal.user.password);
  if (await page.locator('[name=captcha]').count()) await page.fill('[name=captcha]', captcha);
  await page.click('button');
}

const textOf = (request: ModelRequest) =>
  (request.messages.at(-1)?.content ?? []).map((b) => (b.type === 'text' ? b.text : b.type === 'tool_result' ? b.content : '')).join('\n');

export function refOf(page: string, name: string): number {
  const line = page.split('\n').find((l) => /^\[\d+\]/.test(l) && l.includes(`"${name}`));
  const ref = Number(/^\[(\d+)\]/.exec(line ?? '')?.[1]);
  expect(ref, `"${name}" 요소가 화면에 있어야 합니다:\n${page}`).toBeGreaterThan(0);
  return ref;
}

export async function play({ portal, script, approve = () => true, ask = () => null, handoff, run }: Scenario): Promise<ScenarioResult> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-console-flow-'));
  const executablePath = process.env.TEST_CHROME_PATH;
  const store = new MemoryKeyStore();
  const approvals: Approval[] = [];
  const handoffs: Handoff[] = [];
  const requests: string[] = [];
  const logs: unknown[] = [];
  let lastPage = '';
  const steps = [...script];

  const model: ModelClient = {
    next(request) {
      requests.push(JSON.stringify(request));
      lastPage = textOf(request);
      const step = steps.shift();
      if (!step) throw new Error('준비한 응답이 끝났습니다.');
      const [name, raw = {}] = typeof step === 'function' ? step(lastPage) : step;
      const { find, ...input } = raw as Record<string, unknown> & { find?: string };
      if (find !== undefined) input.ref = refOf(lastPage, find);
      return Promise.resolve({ content: [{ type: 'tool_use', id: `t${requests.length}`, name, input }], usage: { inputTokens: 10, outputTokens: 1 } });
    },
  };
  // eslint-disable-next-line prefer-const -- 가짜 사용자가 브라우저보다 먼저 만들어진다
  let browser: BrowserSession;
  const gateway: UserGateway = {
    choose: () => Promise.resolve(null),
    ask: (question) => Promise.resolve(ask(question)),
    approve: async (wait) => {
      approvals.push(wait);
      return approve(wait, browser.page);
    },
    handoff: async (wait, signal) => {
      handoffs.push(wait);
      const result = handoff ? await handoff(wait, browser.page) : await login(browser.page, portal);
      // 사용자는 완료 버튼을 누르지 않는다. 에이전트가 스스로 알아차려야 한다.
      return result ?? new Promise((resolve) => signal?.addEventListener('abort', () => resolve('cancelled')));
    },
  };
  browser = await BrowserSession.open({
    profileDir: path.join(dir, 'profile'), headless: true, ...(executablePath ? { executablePath } : {}),
  });
  try {
    const outcome = await runJob({
      request: '서울 날씨', purpose: '날씨 알림 앱 개발', envName: 'WEATHER_KEY',
      candidate: {
        name: '모의 단기예보', provider: '모의 기관', docsUrl: portal.docsUrl, issueSite: { name: '모의 포털', origins: [portal.origin] },
        cost: 'free', quota: null, approval: 'auto', reason: '테스트', evidenceUrls: [portal.docsUrl],
      },
      browser, gateway, model, keyStore: store, testOrigins: [portal.origin], pollMs: 100, settleMs: 100, log: (e) => logs.push(e), ...run,
    });
    return { outcome, approvals, handoffs, requests, logs: JSON.stringify(logs), store, lastPage, pageUrl: browser.page.url() };
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** 감시기: 비밀 값이 원문, URL 인코딩, base64, JSON 표기로 남아 있지 않은지 본다. */
export function expectNoSecret(where: string, secrets: string[]) {
  for (const secret of secrets) {
    const forms = [secret, encodeURIComponent(secret), encodeURIComponent(secret).toLowerCase(), Buffer.from(secret).toString('base64'), JSON.stringify(secret).slice(1, -1), secret.replaceAll('/', '\\/')];
    for (const form of forms) expect(where.includes(form), '비밀 값이 남아 있습니다').toBe(false);
  }
}

export const secretRef = (page: string) => /\(Decoding\) (\[SECRET_\d+\])/.exec(page)?.[1] ?? '없음';

export const toForm: Step[] = [
  ['click', { find: '활용신청', reason: '신청서 열기' }],
];
export const fillForm: Step[] = [
  ['fill', { find: '활용목적', text: '날씨 알림 앱 개발' }],
  ['set_checked', { find: '이용허락범위', checked: true }],
];
export const submit: Step = ['click', { find: '신청하기', reason: '신청서 제출' }];
export const toKey: Step[] = [
  ['go_retrieve', { reason: '신청 완료' }],
  ['click', { find: '마이페이지', reason: '키 찾기' }],
  ['click', { find: '모의 단기예보', reason: '키 보기' }],
];
export const saveKey: Step = (page) => ['save_key', { secretRef: secretRef(page), envName: 'WEATHER_KEY' }];
export const testKey = (portal: Portal): Step => ['test_key', { request: { method: 'GET', url: `${portal.origin}/api/forecast?serviceKey={KEY}&nx=55` } }];
export const giveUp: Step = ['finish', { code: 'blocked', message: '여기까지' }];
