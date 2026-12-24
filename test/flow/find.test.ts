import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ModelClient } from '../../src/agent/model.ts';
import { BrowserSession } from '../../src/browser/session.ts';
import { JobManager } from '../../src/jobs/manager.ts';
import type { Candidate, UserGateway } from '../../src/shared/types.ts';
import { JsonStore } from '../../src/store/store.ts';
import { startDocsMixed, type DocsMixed } from '../mock-sites/docs-mixed/index.ts';
import { startPortal, type Portal } from '../mock-sites/portal-basic/index.ts';
import { connect, fillForm, login, MemoryKeyStore, refOf, saveKey, submit, testKey, toForm, toKey, type Step } from './harness.ts';

let dir: string;
let portal: Portal;
let docs: DocsMixed;
let systems: string[];
let choices: Candidate[][];
let questions: string[];
let actions: string[];
let modelError: string; // 실패하면 원인을 볼 수 있게 남긴다. 작업 결과에는 오류의 종류만 있다
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-console-find-'));
  portal = await startPortal();
  docs = await startDocsMixed([{ title: '모의 단기예보', url: portal.docsUrl, snippet: '날씨 예보 무료' }]);
  [systems, choices, questions, actions] = [[], [], [], []];
  modelError = '';
});
afterEach(async () => {
  await portal.close();
  await docs.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

type Pick = (candidates: Candidate[]) => Candidate | null | Promise<Candidate | null>;
async function boot(script: Step[], pick: Pick, keys = new MemoryKeyStore(), answer: string | null = '다른 데이터가 필요해요') {
  const steps = [...script];
  const model: ModelClient = {
    next({ system, prompt }) {
      systems.push(system);
      const step = steps.shift();
      if (!step) throw new Error('준비한 응답이 끝났습니다.');
      try {
        const made = typeof step === 'function' ? step(prompt) : step;
        if (!Array.isArray(made)) throw new Error('도구 호출만 쓴다');
        const { find, ...input } = (made[1] ?? {}) as Record<string, unknown> & { find?: string };
        if (find) input.ref = refOf(prompt, find);
        return Promise.resolve({ toolCalls: [{ name: made[0], input }], text: '', usage: { inputTokens: 5, outputTokens: 1 } });
      } catch (error) {
        modelError = String(error);
        throw error;
      }
    },
  };
  const browser = await BrowserSession.open({ profileDir: path.join(dir, 'profile'), headless: true, ...(process.env.TEST_CHROME_PATH ? { executablePath: process.env.TEST_CHROME_PATH } : {}) });
  const gateway: UserGateway = {
    choose: (c) => { choices.push(c); return Promise.resolve(pick(c)); },
    ask: (q) => { questions.push(q); return Promise.resolve(answer); },
    approve: (w) => { actions.push(w.action); return Promise.resolve(true); },
    handoff: async (_, signal) => {
      await login(browser.page, portal);
      return new Promise((resolve) => signal?.addEventListener('abort', () => resolve('done')));
    },
  };
  const manager = new JobManager({
    store: new JsonStore(path.join(dir, 'state.json')), keyStore: keys, model, search: docs.search, gateway, browser,
    run: { testOrigins: [portal.origin, docs.origin], pollMs: 100, settleMs: 100, retryMs: 10 },
  });
  return { manager, browser };
}
const goal: Step = ['set_goal', { goal: '서울 시간대별 날씨 예보' }];
const proposal = (url: string, name = '모의 단기예보'): Step => ['propose_candidates', { candidates: [{ name, provider: '모의 기관', docsUrl: url, issueUrl: url, cost: 'free', quota: null, approval: 'auto', reason: '시간대별 예보', evidenceUrls: [url] }] }];
const seek = (): Step[] => [goal, ['search_web', { query: '날씨 예보 API' }], ['open_url', { url: portal.docsUrl }], proposal(portal.docsUrl)];
const rest = (): Step[] => [...toForm, ...fillForm, submit, ...toKey, (page) => ['save_key', { secretRef: (saveKey as (p: string) => [string, { secretRef: string }])(page)[1].secretRef, envName: '_127_0_0_1_API_KEY' }], testKey(portal), connect];
const ask = { serviceId: 's1', request: '날씨 예보가 필요해', purpose: '날씨 앱' };

it('문장으로 요청하면 찾고, 한 번 고르면 신청과 연결까지 이어진다', async () => {
  let before = -1;
  const { manager, browser } = await boot([...seek(), ...rest()], (c) => { before = manager.connections('s1').length; return c[0] ?? null; });
  const job = await manager.start(ask);
  await browser.close();
  expect(job, `${job.result?.message} ${modelError}`).toMatchObject({ status: 'succeeded', result: { code: 'connected' }, goal: '서울 시간대별 날씨 예보', chosen: { docsUrl: portal.docsUrl, cost: 'free' } });
  expect(before).toBe(0);                         // 고르기 전에는 연결도 신청도 없다
  expect(choices).toHaveLength(1);
  expect(actions).toHaveLength(1);                // 신청 제출만 승인받는다. 테스트 호출은 고를 때 알렸다
  expect(job.steps).toBe(systems.length);         // 찾은 단계도 센다
  expect(job.usage.searches).toBe(1);
  expect(manager.connections('s1')).toMatchObject([{ status: 'ok', provider: '모의 기관' }]);
});

it('모두 거절하면 이유를 묻고 한 번 더 찾고, 또 거절하면 끝낸다', async () => {
  const { manager, browser } = await boot([...seek(), ['open_url', { url: docs.url('/air') }], proposal(docs.url('/air'), '대기오염')], () => null);
  const job = await manager.start(ask);
  await browser.close();
  expect(job).toMatchObject({ status: 'failed', result: { code: 'user_rejected' } });
  expect(choices.map((c) => c[0]?.name)).toEqual(['모의 단기예보', '대기오염']);
  expect(questions).toHaveLength(1);
  expect(systems[4]).toContain('다른 데이터가 필요해요');
  expect(manager.connections('s1')).toEqual([]);
  expect(portal.applications).toEqual([]);
});

it('무료 API가 없으면 대안을 알리고 끝낸다', async () => {
  const { manager, browser } = await boot([goal, ['finish', { code: 'no_free_api', message: '없습니다. 파일 데이터를 쓸 수 있습니다.' }]], () => null);
  const job = await manager.start(ask);
  await browser.close();
  expect(job).toMatchObject({ status: 'failed', result: { code: 'no_free_api', message: '없습니다. 파일 데이터를 쓸 수 있습니다.' } });
  expect(choices).toEqual([]);
});

it('고르는 중에 꺼지면 다시 찾지 않고 같은 후보를 다시 보여준다', async () => {
  let reached!: () => void;
  const waiting = new Promise<void>((resolve) => { reached = resolve; });
  const a = await boot(seek(), () => { reached(); return new Promise(() => {}); });
  void a.manager.start(ask).catch(() => {});
  await waiting;
  expect(a.manager.jobs()[0]).toMatchObject({ status: 'waiting_user', phase: 'compare', wait: { kind: 'choice', canRetry: true } });
  await a.browser.close();
  systems = [];
  const b = await boot([['finish', { code: 'blocked', message: '여기까지' }]], (c) => c[0] ?? null);
  const [job] = b.manager.jobs();
  expect(job).toMatchObject({ status: 'paused', phase: 'compare' });
  await b.manager.resume(job?.id ?? '');
  await b.browser.close();
  expect(choices[1]).toEqual(choices[0]);
  expect(systems).toHaveLength(1);
  expect(systems[0]).toContain('현재 단계: apply');
});

it('고르는 중에 중단하면 취소로 끝난다', async () => {
  const { manager, browser } = await boot(seek(), () => { manager.cancel(manager.jobs()[0]?.id ?? ''); return new Promise(() => {}); });
  expect(await manager.start(ask)).toMatchObject({ status: 'cancelled', result: { code: 'cancelled' } });
  await browser.close();
});
