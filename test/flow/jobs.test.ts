import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ModelClient } from '../../src/agent/model.ts';
import { BrowserSession } from '../../src/browser/session.ts';
import { JobManager } from '../../src/jobs/manager.ts';
import { JsonStore } from '../../src/store/store.ts';
import type { UserGateway, UserWait } from '../../src/shared/types.ts';
import { startPortal, type Portal } from '../mock-sites/portal-basic/index.ts';
import { startReviewPortal } from '../mock-sites/portal-review/index.ts';
import { connect, expectNoSecret, fillForm, login, MemoryKeyStore, refOf, saveKey, submit, testKey, toForm, toKey, type Step } from './harness.ts';

let dir: string;
let portal: Portal;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-console-jobs-')); });
afterEach(async () => {
  await portal.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});
const file = () => path.join(dir, 'state.json');

/** 서버를 한 번 실행한 것과 같다. 같은 폴더로 다시 부르면 재시작이다. */
async function boot(script: Step[], keyStore: MemoryKeyStore, approve: (w: Extract<UserWait, { kind: 'approval' }>) => boolean | Promise<boolean> = () => true) {
  const steps = [...script];
  const prompts: string[] = [];
  const model: ModelClient = {
    next({ prompt }) {
      prompts.push(prompt);
      const step = steps.shift();
      if (!step) throw new Error('준비한 응답이 끝났습니다.');
      const made = typeof step === 'function' ? step(prompt) : step;
      if (!Array.isArray(made)) throw new Error('도구 호출만 쓴다');
      const { find, ...input } = (made[1] ?? {}) as Record<string, unknown> & { find?: string };
      if (find) input.ref = refOf(prompt, find);
      return Promise.resolve({ toolCalls: [{ name: made[0], input }], text: '', usage: { inputTokens: 5, outputTokens: 1 } });
    },
  };
  const browser = await BrowserSession.open({ profileDir: path.join(dir, 'profile'), headless: true, ...(process.env.TEST_CHROME_PATH ? { executablePath: process.env.TEST_CHROME_PATH } : {}) });
  const gateway: UserGateway = {
    choose: () => Promise.resolve(null), ask: () => Promise.resolve(null), approve: (w) => Promise.resolve(approve(w)),
    handoff: async (_, signal) => {
      await login(browser.page, portal);
      return new Promise((resolve) => signal?.addEventListener('abort', () => resolve('done')));
    },
  };
  const manager = new JobManager({ store: new JsonStore(file()), keyStore, model, gateway, browser, run: { testOrigins: [portal.origin], pollMs: 100, settleMs: 100, retryMs: 10 } });
  return { manager, browser, prompts };
}
const request = () => ({
  serviceId: 's1', request: '날씨', envName: 'WEATHER_KEY', purpose: '날씨 앱',
  candidate: {
    name: '모의 단기예보', provider: '모의 기관', docsUrl: portal.docsUrl, issueSite: { name: '모의 포털', origins: [portal.origin] },
    cost: 'free' as const, quota: null, approval: 'auto' as const, reason: '테스트', evidenceUrls: [portal.docsUrl],
  },
});

it('FLOW-09 관리자 승인을 기다리는 동안 일시 중지하고, 승인 뒤 이어서 키를 저장한다', async () => {
  portal = await startReviewPortal();
  const keys = new MemoryKeyStore();
  const a = await boot([...toForm, ...fillForm, submit, ...toKey, ['finish', { code: 'provider_review', message: '승인 대기' }]], keys);
  const job = await a.manager.start(request());
  expect(job).toMatchObject({ status: 'paused', phase: 'retrieve', result: { code: 'provider_review' } });
  await a.browser.close();

  portal.finishReview();
  // 브라우저를 껐다 켜서 로그인이 풀렸다. 로그인하면 신청서 화면으로 간다.
  const b = await boot([['click', { find: '마이페이지', reason: '' }], ['open_url', { url: `${portal.origin}/my` }], ['click', { find: '모의 단기예보', reason: '' }], saveKey, testKey(portal), connect], keys);
  const done = await b.manager.resume(job.id);
  await b.browser.close();
  expect(done).toMatchObject({ status: 'succeeded', result: { code: 'connected' } });
  expect(done.steps).toBeGreaterThan(job.steps);
  expect(portal.applications).toHaveLength(1);
  const [connection] = b.manager.connections('s1');
  expect(connection).toMatchObject({ status: 'ok', envName: 'WEATHER_KEY' });
  expect(keys.saved.get(connection?.keyRef ?? '')).toBe(portal.key);
  expectNoSecret(fs.readFileSync(file(), 'utf8'), [portal.key, portal.user.password]);
  if (process.platform !== 'win32') expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
});

it('FLOW-13 승인 대기 중 서버가 꺼지면 이전 승인을 쓰지 않고 다시 묻는다', async () => {
  portal = await startPortal();
  const keys = new MemoryKeyStore();
  let waiting!: () => void;
  const reached = new Promise<void>((resolve) => { waiting = resolve; });
  const a = await boot([...toForm, ...fillForm, submit], keys, (w) => {
    if (!w.action.includes('신청하기')) return true;
    waiting();
    return new Promise(() => {}); // 답하기 전에 서버가 꺼진다
  });
  const running = a.manager.start(request());
  await reached;
  expect(a.manager.jobs()[0]).toMatchObject({ status: 'waiting_user', wait: { kind: 'approval' } });
  const saved = fs.readFileSync(file(), 'utf8');
  await a.browser.close();
  void running.catch(() => {});

  const file2 = path.join(dir, 'state.json');
  fs.writeFileSync(file2, saved);
  const asked: string[] = [];
  const b = await boot([...toForm, ...fillForm, submit, ['finish', { code: 'user_rejected', message: '' }]], keys, (w) => {
    asked.push(w.action);
    return !w.action.includes('신청하기');
  });
  const [job] = b.manager.jobs();
  expect(job).toMatchObject({ status: 'paused', wait: null, phase: 'apply' });
  await b.manager.resume(job?.id ?? '');
  await b.browser.close();
  expect(asked.some((a) => a.includes('신청하기'))).toBe(true);
  expect(portal.applications).toEqual([]);
});

it('작업은 한 번에 하나만 실행하고, 중단할 수 있다', async () => {
  portal = await startPortal();
  let waiting!: () => void;
  const reached = new Promise<void>((resolve) => { waiting = resolve; });
  const a = await boot([...toForm, ...fillForm, submit], new MemoryKeyStore(), () => { waiting(); return new Promise(() => {}); });
  const running = a.manager.start(request());
  await reached;
  await expect(a.manager.start(request())).rejects.toThrow('한 번에 한 작업');
  a.manager.cancel(a.manager.jobs()[0]?.id ?? '');
  expect(await running).toMatchObject({ status: 'cancelled', wait: null });
  await a.browser.close();
  await expect(a.manager.resume(a.manager.jobs()[0]?.id ?? '')).rejects.toThrow('이어서');
});
