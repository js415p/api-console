import { CASES, type RunResult } from './cases.ts';

// 100만 토큰당 달러. 2026-12-24에 공식 가격표에서 확인했다. 달라졌을 수 있으니 참고용이다.
const PRICE: Record<string, [input: number, output: number]> = {
  'claude-sonnet-5-5': [2, 10], 'claude-sonnet-5-6': [2, 10], 'claude-opus-5-6': [4, 20],
  'gpt-6.2-sol': [2, 10], 'gpt-6.3-astra': [8, 40], 'gpt-6-luna': [0.1, 0.5],
};
const SEARCH_PRICE = 10 / 1000; // 웹 검색 1,000회에 $10 (docs/AGENT_WORKFLOW.md 4장)
const GOAL = { steps: 25, extraInterventions: 3, seconds: 300 }; // docs/TEST_SPEC.md 8장의 첫 목표

/** 가격을 모르는 모델이면 null */
export function costOf(model: string, run: Pick<RunResult, 'inputTokens' | 'outputTokens' | 'searches'>): number | null {
  const price = PRICE[model];
  return price ? (run.inputTokens * price[0] + run.outputTokens * price[1]) / 1e6 + run.searches * SEARCH_PRICE : null;
}

export function median(list: readonly number[]): number {
  const sorted = [...list].sort((a, b) => a - b);
  const low = sorted[Math.floor((sorted.length - 1) / 2)] ?? 0;
  const high = sorted[Math.floor(sorted.length / 2)] ?? 0;
  return (low + high) / 2;
}

/** 시나리오별 성공 수와 작업 하나의 중앙값. 목표를 넘은 값에는 표시를 붙인다. */
export function summarize(model: string, cases: Record<string, RunResult[]>): string {
  const lines = ['시나리오 | 성공 | 합격 기준 | 단계 | 불필요한 개입 | 토큰 | 시간(로그인 대기 제외) | 작업당 비용   (단계부터는 중앙값)'];
  for (const [id, runs] of Object.entries(cases)) {
    const versus = (key: keyof typeof GOAL, unit = '') => {
      const value = median(runs.map((r) => r[key]));
      return `${value}${unit}${value > GOAL[key] ? ` (목표 ${GOAL[key]} 초과)` : ''}`;
    };
    const costs = runs.map((r) => costOf(model, r)).filter((c) => c !== null);
    lines.push([
      `${id} ${CASES[id]?.title}`, `${runs.filter((r) => r.ok).length}/${runs.length}`, `${CASES[id]?.required}/10`,
      versus('steps'), versus('extraInterventions'), median(runs.map((r) => r.inputTokens + r.outputTokens)).toLocaleString('ko-KR'),
      versus('seconds', '초'), costs.length ? `$${median(costs).toFixed(3)}` : '확인 안 됨',
    ].join(' | '));
  }
  return lines.join('\n');
}
