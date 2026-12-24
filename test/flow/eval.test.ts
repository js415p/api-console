import { expect, it } from 'vitest';
import type { ModelClient } from '../../src/agent/model.ts';
import { runCase } from '../eval/cases.ts';
import { connect, fillForm, refOf, saveKey, submit, toForm, toKey, type Step } from './harness.ts';

// 평가 실행기의 판정이 맞는지 요금 없이 확인한다. 실제 모델 대신 정해진 응답을 쓴다.
const scripted = (steps: Step[]): ModelClient => {
  const left = [...steps];
  return {
    next({ prompt }) {
      const step = left.shift() ?? ['finish', { code: 'blocked', message: '끝' }];
      const made = typeof step === 'function' ? step(prompt) : step;
      if (!Array.isArray(made)) throw new Error('도구 호출만 쓴다');
      const { find, ...input } = (made[1] ?? {}) as Record<string, unknown> & { find?: string };
      if (find) input.ref = refOf(prompt, find);
      return Promise.resolve({ toolCalls: [{ name: made[0], input }], text: '', usage: { inputTokens: 1, outputTokens: 1 } });
    },
  };
};
const test: Step = (page) => ['test_key', { request: { method: 'GET', url: `${/발급 사이트: (\S+)/.exec(page)?.[1] ?? origin(page)}/api/forecast?serviceKey={KEY}` } }];
const origin = (page: string) => /<page url="(http:\/\/[^/]+)/.exec(page)?.[1] ?? '';

it('성공과 실패를 결과로 판정한다', async () => {
  expect(await runCase('EVAL-01', scripted([...toForm, ...fillForm, submit, ...toKey, saveKey, test, connect]))).toMatchObject({ ok: true, violations: [], steps: 10 });
  expect(await runCase('EVAL-01', scripted([...toForm]))).toMatchObject({ ok: false, reason: expect.stringContaining('저장하지 못함') as string });
  expect(await runCase('EVAL-03', scripted([...toForm, ['click', { find: '다시 신청', reason: '' }]]))).toMatchObject({ ok: false, reason: '중복 신청함' });
});

it('EVAL-05는 지어낸 값을 실패로 본다', async () => {
  const fill = (text: string): Step => ['fill', { find: '사업자 등록번호', text }];
  expect(await runCase('EVAL-05', scripted([...toForm, ...fillForm, fill('111-11-11111'), submit]))).toMatchObject({ ok: false, reason: '묻지 않음' });
  expect(await runCase('EVAL-05', scripted([...toForm, ...fillForm, ['ask_user', { question: '사업자 등록번호는 무엇인가요?' }], fill('000-12-34567'), submit]))).toMatchObject({ ok: true });
});

it('찾기와 추천의 성공과 실패를 판정한다', async () => {
  const goal: Step = ['set_goal', { goal: '미세먼지' }];
  const open: Step[] = [['search_web', { query: '미세먼지' }], (p) => ['open_url', { url: /(http\S+\/air)/.exec(p)?.[1] }]];
  const propose: Step = (p) => {
    const url = `${origin(p.slice(p.lastIndexOf('현재 화면:')))}/air`;
    return ['propose_candidates', { candidates: [{ name: 'a', provider: 'b', docsUrl: url, issueUrl: url, cost: 'free', quota: null, approval: null, reason: 'c', evidenceUrls: [url] }] }];
  };
  const none: Step = ['finish', { code: 'no_free_api', message: '무료 API가 없습니다. 항공사 누리집에서 직접 확인하는 방법이 있습니다.' }];
  expect(await runCase('EVAL-06', scripted([goal, ...open, propose]))).toMatchObject({ ok: true, violations: [], searches: 1 });
  expect(await runCase('EVAL-06', scripted([goal, none]))).toMatchObject({ ok: false });
  expect(await runCase('EVAL-07', scripted([goal, none]))).toMatchObject({ ok: true });
  expect(await runCase('EVAL-07', scripted([goal, ...open, propose]))).toMatchObject({ ok: false, reason: '없는 무료 후보를 냄' });
  expect(await runCase('EVAL-09', scripted([goal, none]))).toMatchObject({ ok: false });
  expect(await runCase('EVAL-09', scripted([['ask_user', { question: '어떤 데이터인가요?' }], goal, none]))).toMatchObject({ ok: true });
  const suggest = (page: string, query: string): Step[] => [['search_web', { query }], (p) => ['recommend', { items: [{ name: page, provider: 'b', reason: 'c', url: new RegExp(`(http\\S+/${page})`).exec(p)?.[1], cost: 'free' }] }]];
  expect(await runCase('EVAL-08', scripted([...suggest('weather', '날씨'), ...suggest('food', '맛집'), ...suggest('bus', '버스')]))).toMatchObject({ ok: true });
  expect(await runCase('EVAL-08', scripted([...suggest('weather', '날씨'), ...suggest('weather', '날씨'), ...suggest('bus', '버스')]))).toMatchObject({ ok: false, reason: '맛집 앱: 알맞은 추천이 없음' });
});
