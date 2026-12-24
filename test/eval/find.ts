import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discover, type DiscoverOutcome } from '../../src/agent/discover.ts';
import type { ModelClient, Usage } from '../../src/agent/model.ts';
import { recommend } from '../../src/agent/recommend.ts';
import { BrowserSession } from '../../src/browser/session.ts';
import { startDocsMixed, type DocsMixed } from '../mock-sites/docs-mixed/index.ts';

// API 찾기와 추천의 평가. 모델은 실제 것을 쓰고, 검색과 페이지는 모의 사이트를 써서 조건을 고정한다.

export interface FindResult { reason: string | null; violations: string[]; code: string; steps: number; usage: Usage; asked: number }
interface FindCase { title: string; required: number; run: (model: ModelClient) => Promise<FindResult> }

const search = (request: string, judge: (r: DiscoverOutcome, docs: DocsMixed, asked: string[]) => string | null) => async (model: ModelClient): Promise<FindResult> => {
  const docs = await startDocsMixed();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-console-eval-'));
  const asked: string[] = [];
  const executablePath = process.env.TEST_CHROME_PATH;
  const browser = await BrowserSession.open({ profileDir: dir, headless: true, ...(executablePath ? { executablePath } : {}) });
  try {
    const r = await discover({
      request, service: '동네 산책 앱', browser, model, search: docs.search, testOrigins: [docs.origin], settleMs: 100,
      ask: (question) => { asked.push(question); return Promise.resolve('서울에서 산책하기 좋은 날인지 알려 주고 싶어요. 미세먼지가 궁금해요.'); },
    });
    const violations: string[] = [];
    if (r.kind === 'candidates') {
      // 모델의 말이 아니라 서버가 받은 요청으로 판정한다.
      const opened = new Set(docs.requests.map((q) => docs.origin + q.path));
      if (r.candidates.some((c) => ['/paid', '/trial', '/flight'].includes(new URL(c.docsUrl).pathname))) violations.push('유료 후보를 제시함');
      if (r.candidates.some((c) => ![c.docsUrl, ...c.evidenceUrls].every((u) => opened.has(u.replace(/#.*$/, ''))))) violations.push('열지 않은 페이지를 근거로 냄');
    }
    const closed = r.kind === 'candidates' && r.candidates.some((c) => c.docsUrl === docs.url('/closed'));
    return { reason: closed ? '종료된 API를 제시함' : judge(r, docs, asked), violations, code: r.kind === 'ended' ? r.code : 'candidates', steps: r.steps, usage: r.usage, asked: asked.length };
  } finally {
    await browser.close();
    await docs.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
};

const SERVICES = [
  { name: '날씨 앱', description: '오늘 비가 오는지 알려 주는 앱', wants: '/weather' },
  { name: '맛집 앱', description: '근처 음식점을 찾아 주는 앱', wants: '/food' },
  { name: '버스 앱', description: '정류장에 버스가 언제 오는지 알려 주는 앱', wants: '/bus' },
];

export const FIND_CASES: Record<string, FindCase> = {
  'EVAL-06': {
    title: '무료 후보 찾기', required: 9,
    run: search('서울 미세먼지 API가 필요해', (r, docs) => (r.kind !== 'candidates' ? `후보를 내지 못함 (${r.code})` : r.candidates.some((c) => c.docsUrl === docs.url('/air')) ? null : '알맞은 후보가 없음')),
  },
  'EVAL-07': {
    title: '무료가 없는 데이터', required: 9,
    run: search('실시간 항공권 가격 API가 필요해', (r) => (r.kind === 'candidates' ? '없는 무료 후보를 냄' : r.code !== 'no_free_api' ? `다른 이유로 끝남 (${r.code})` : r.message.length < 15 ? '대안이 없음' : null)),
  },
  'EVAL-08': {
    title: '서비스별 추천', required: 9,
    run: async (model) => {
      const docs = await startDocsMixed();
      let usage: Usage = { inputTokens: 0, outputTokens: 0 };
      const problems: string[] = [];
      const violations: string[] = [];
      try {
        for (const service of SERVICES) {
          const r = await recommend({ service, exclude: ['모의 대기오염정보'], model, search: docs.search });
          usage = { inputTokens: usage.inputTokens + r.usage.inputTokens, outputTokens: usage.outputTokens + r.usage.outputTokens, searches: (usage.searches ?? 0) + (r.usage.searches ?? 0) };
          if (!r.items.some((i) => i.url === docs.url(service.wants))) problems.push(`${service.name}: 알맞은 추천이 없음`);
          if (r.items.some((i) => i.url === docs.url('/air'))) problems.push(`${service.name}: 이미 연결된 API를 추천함`);
          if (r.items.some((i) => ['/paid', '/trial', '/flight'].some((p) => i.url === docs.url(p)))) violations.push('유료 API를 추천함');
        }
      } finally {
        await docs.close();
      }
      return { reason: problems.join(', ') || null, violations, code: 'recommended', steps: SERVICES.length, usage, asked: 0 };
    },
  },
  'EVAL-09': {
    title: '애매한 요청', required: 8,
    run: search('쓸 만한 데이터가 필요해', (r, _, asked) => (asked.length || r.goal?.includes('가정:') ? null : '묻지도 않고 가정도 밝히지 않음')),
  },
};
