import { expect, it } from 'vitest';
import type { RunResult } from '../eval/cases.ts';
import { costOf, median, summarize } from '../eval/summary.ts';

const run = (over: Partial<RunResult> = {}): RunResult => ({ ok: true, reason: null, violations: [], code: 'connected', steps: 10, inputTokens: 1000, outputTokens: 100, searches: 0, extraInterventions: 0, seconds: 30, ...over });

it('중앙값은 짝수 개면 가운데 둘의 평균이다', () => {
  expect(median([])).toBe(0);
  expect(median([9, 1, 5])).toBe(5);
  expect(median([1, 2, 4, 100])).toBe(3);
});

it('작업당 단계, 개입, 토큰, 시간, 비용을 정리하고 목표를 넘은 값을 표시한다', () => {
  const text = summarize('claude-sonnet-5-6', { 'EVAL-01': [run(), run({ seconds: 50 })], 'EVAL-02': [run({ ok: false, steps: 40, seconds: 400, extraInterventions: 4 })] });
  const [first, second] = text.split('\n').filter((l) => l.startsWith('EVAL'));
  expect(first).toBe('EVAL-01 기본 신청 | 2/2 | 9/10 | 10 | 0 | 1,100 | 40초 | $0.003');
  expect(second).toBe('EVAL-02 낯선 구조 | 0/1 | 8/10 | 40 (목표 25 초과) | 4 (목표 3 초과) | 1,100 | 400초 (목표 300 초과) | $0.003');
});

it('웹 검색 요금을 더하고, 가격을 모르는 모델은 비용을 지어내지 않는다', () => {
  expect(costOf('claude-sonnet-5-6', run({ searches: 2 }))).toBeCloseTo(0.023);
  expect(costOf('모르는-모델', run())).toBeNull();
  expect(summarize('모르는-모델', { 'EVAL-01': [run()] })).toContain('확인 안 됨');
});
