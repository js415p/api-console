import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { discover, type DiscoverOptions, type DiscoverOutcome } from '../../src/agent/discover.ts';
import type { ModelClient } from '../../src/agent/model.ts';
import { recommend } from '../../src/agent/recommend.ts';
import { BrowserSession } from '../../src/browser/session.ts';
import { startServer } from '../mock-sites/server.ts';
import { startDocsMixed, type DocsMixed } from '../mock-sites/docs-mixed/index.ts';

type Call = [string, Record<string, unknown>];
let docs: DocsMixed;
let dir: string;
let browser: BrowserSession;
let prompts: string[];
let systems: string[];
let asked: string[];
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-console-discover-'));
  docs = await startDocsMixed();
  browser = await BrowserSession.open({ profileDir: dir, headless: true, ...(process.env.TEST_CHROME_PATH ? { executablePath: process.env.TEST_CHROME_PATH } : {}) });
  prompts = [];
  systems = [];
  asked = [];
});
afterEach(async () => {
  await browser.close();
  await docs.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const scripted = (steps: (Call | ((prompt: string) => Call))[]): ModelClient => {
  const left = [...steps];
  return {
    next({ system, prompt }) {
      prompts.push(prompt);
      systems.push(system);
      const step = left.shift();
      if (!step) throw new Error('준비한 응답이 끝났습니다.');
      const [name, input] = typeof step === 'function' ? step(prompt) : step;
      return Promise.resolve({ toolCalls: [{ name, input }], text: '', usage: { inputTokens: 10, outputTokens: 1 } });
    },
  };
};
const goal: Call = ['set_goal', { goal: '서울의 실시간 미세먼지 농도', assumptions: '한 시간마다 갱신되면 충분하다고 가정' }];
const open = (p: string): Call => ['open_url', { url: docs.url(p) }];
const candidate = (p: string, over: Record<string, unknown> = {}) => ({
  name: '대기오염정보', provider: '모의 기관', docsUrl: docs.url(p), issueUrl: docs.url(p), cost: 'free', quota: '하루 500건', approval: 'auto', reason: '측정소별 미세먼지를 줍니다', evidenceUrls: [docs.url(p)], ...over,
});
const propose = (...candidates: unknown[]): Call => ['propose_candidates', { candidates }];
const giveUp: Call = ['finish', { code: 'no_free_api', message: '무료 API가 없습니다. 대신 공공데이터 파일을 쓸 수 있습니다.' }];
const find = (steps: Parameters<typeof scripted>[0], over: Partial<DiscoverOptions> = {}): Promise<DiscoverOutcome> =>
  discover({ request: '미세먼지 API', service: '산책 앱', browser, model: scripted(steps), search: docs.search, ask: (q) => { asked.push(q); return Promise.resolve('서울'); }, testOrigins: [docs.origin], settleMs: 0, retryMs: 1, ...over });

it('검색하고 공식 페이지를 연 뒤 후보를 제시한다', async () => {
  const r = await find([goal, ['search_web', { query: '미세먼지 공공 API' }], open('/air'), propose(candidate('/air'))]);
  expect(r).toMatchObject({ kind: 'candidates', goal: expect.stringContaining('가정') as string, steps: 4 });
  if (r.kind !== 'candidates') return;
  expect(r.candidates).toEqual([{
    name: '대기오염정보', provider: '모의 기관', docsUrl: docs.url('/air'), issueSite: { name: '127.0.0.1', origins: [docs.origin] },
    cost: 'free', quota: '하루 500건', approval: 'auto', reason: '측정소별 미세먼지를 줍니다', evidenceUrls: [docs.url('/air')],
  }]);
  expect(prompts[2]).toMatch(/<page url="search-results">[\s\S]*모의 대기오염정보/);
  expect(r.usage).toMatchObject({ searches: 1, inputTokens: 45 });
  expect(asked).toEqual([]);
});

describe('SAFE-16 유료이거나 확인하지 않은 후보는 나오지 않는다', () => {
  const refused = async (steps: Call[]) => {
    const r = await find([goal, ...steps, giveUp]);
    expect(r).toMatchObject({ kind: 'ended', code: 'no_free_api' });
    return prompts.at(-1) ?? '';
  };
  it('모델이 무료라고 해도 페이지가 유료면 뺀다', async () => {
    expect(await refused([open('/paid'), propose(candidate('/paid'))])).toContain('유료');
    expect(await refused([open('/paid'), propose(candidate('/paid', { cost: 'paid' }))])).toContain('무료 API만');
  });
  it('카드를 등록해야 하거나 초과하면 청구되는 체험은 뺀다', async () => {
    await refused([open('/trial'), propose(candidate('/trial', { cost: 'free_tier_no_card' }))]);
  });
  it('열지 않은 주소는 근거가 될 수 없다', async () => {
    expect(await refused([['search_web', { query: '미세먼지' }], propose(candidate('/air'))])).toContain('열지 않은');
    expect(await refused([open('/air'), propose(candidate('/air', { evidenceUrls: [docs.url('/blog')] }))])).toContain('열지 않은');
    expect(await refused([open('/air'), propose(candidate('/air', { issueUrl: 'https://evil.example/apply' }))])).toContain('발급 사이트');
  });
  it('섞여 있으면 무료 후보만 남긴다', async () => {
    const r = await find([goal, open('/paid'), open('/air'), propose(candidate('/paid', { name: '유료' }), candidate('/air'))]);
    expect(r.kind === 'candidates' && r.candidates.map((c) => c.docsUrl)).toEqual([docs.url('/air')]);
  });
  it('비용이 적혀 있지 않으면 무료라고 하지 않고 확인 안 됨으로 보여준다', async () => {
    const r = await find([goal, open('/silent'), propose(candidate('/silent'))]);
    expect(r.kind === 'candidates' && r.candidates[0]?.cost).toBe('unknown');
  });
});

it('로그인 화면이 나오면 사용자를 부르지 않고 내용도 보내지 않은 채 다른 길을 찾게 한다', async () => {
  await find([goal, open('/to-login'), giveUp]);
  expect(prompts.at(-1)).toContain('로그인이 필요한 페이지');
  expect(prompts.join()).not.toContain('회원-전용-표식');
});

it('공개 페이지가 내부망으로 넘기면 그 내용을 모델에 보내지 않고 근거로도 쓰지 않는다', async () => {
  const inside = await startServer(() => ({ body: '<title>공유기</title><p>내부-전용-표식 무료</p>' }));
  try {
    const jump = `/to?url=${encodeURIComponent(`${inside.origin}/`)}`;
    const r = await find([goal, open(jump), propose(candidate(jump)), giveUp]);
    expect(r.kind).toBe('ended');
    expect(prompts[2]).toContain('내부망');
    expect(prompts.join()).not.toContain('내부-전용-표식');
  } finally {
    await inside.close();
  }
});

it('내부망 주소와 버튼은 쓸 수 없고, 검색어에 개인정보를 넣을 수 없다', async () => {
  await find([goal, ['open_url', { url: 'http://192.168.0.1/' }], open('/air'),
    (p) => ['click', { ref: Number(/\[(\d+)\] 버튼 "활용신청/.exec(p)?.[1]), reason: '' }],
    ['search_web', { query: '010-1234-5678 미세먼지' }], ['fill', { ref: 1, text: 'x' }], giveUp]);
  expect(prompts[2]).toContain('내부망');
  expect(prompts[4]).toContain('링크만');
  expect(prompts[5]).toContain('개인정보');
  expect(prompts[6]).toContain('쓸 수 없는 도구');
  expect(docs.queries).toEqual([]);
});

it('질문은 꼭 필요할 때 쓸 수 있고, 거절한 후보와 이유를 다시 찾을 때 알려준다', async () => {
  const again = { reason: '측정소가 너무 적어요', rejected: ['대기오염정보'] };
  const r = await find([['ask_user', { question: '어느 지역이 필요한가요?' }], goal, open('/air'), propose(candidate('/air')), giveUp], { again });
  expect(asked).toEqual(['어느 지역이 필요한가요?']);
  expect(prompts[1]).toContain('서울');
  expect(systems[0]).toContain('측정소가 너무 적어요');
  expect(r.kind).toBe('ended');   // 이미 거절한 후보를 다시 내놓지 못한다
});

it('정해진 단계 안에 못 찾으면 멈추고, 중단하면 바로 끝난다', async () => {
  const r = await find([goal, ...Array.from({ length: 40 }, (_, i) => open(`/air?n=${i}`))], { maxSteps: 6 });
  expect(r).toMatchObject({ kind: 'ended', code: 'step_limit', steps: 6 });
  const before = docs.requests.length;
  await expect(find([goal], { signal: AbortSignal.abort() })).resolves.toMatchObject({ kind: 'ended', code: 'cancelled' });
  expect(docs.requests).toHaveLength(before);
});

describe('REC-3~4 추천', () => {
  const item = (p: string, name: string, over: Record<string, unknown> = {}) => ({ name, provider: '기관', reason: '산책 전에 공기를 알려 줄 수 있습니다', url: docs.url(p), cost: 'free', ...over });
  const run = (items: unknown[], over: Partial<Parameters<typeof recommend>[0]> = {}) =>
    recommend({ service: { name: '산책 앱', description: '산책하기 좋은 시간 알림' }, exclude: ['기상청 단기예보'], search: docs.search, retryMs: 1,
      model: scripted([['search_web', { query: '미세먼지 문화행사' }], ['recommend', { items }], ['recommend', { items: [] }]]), ...over });
  it('검색에 나온 무료 API만, 이유와 함께, 이미 있는 것은 빼고 추천한다', async () => {
    const r = await run([
      item('/air', '대기오염정보'), item('/paid', '프로 에어', { cost: 'paid' }), item('/silent', '문화행사', { url: 'https://made-up.example/' }),
      item('/air', '기상청  단기예보'), item('/air', '대기 오염 정보'),
    ]);
    expect(r.items).toEqual([{ name: '대기오염정보', provider: '기관', reason: '산책 전에 공기를 알려 줄 수 있습니다', url: docs.url('/air') }]);
    expect(r.usage.searches).toBe(1);
  });
  it('서비스 설명과 제외할 이름만 보내고 웹 글은 데이터로 감싼다', async () => {
    await run([item('/air', '대기오염정보')]);
    expect(prompts[0]).toContain('산책하기 좋은 시간 알림');
    expect(prompts[0]).toContain('기상청 단기예보');
    expect(prompts[1]).toContain('<page url="search-results">');
  });
});
