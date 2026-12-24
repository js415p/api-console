import { expect, it } from 'vitest';
import { costOnPage } from '../../src/agent/cost.ts';

it('페이지에 적힌 글로 비용을 판단하고, 애매하면 무료라고 하지 않는다', () => {
  const cases: [string, string][] = [
    ['비용부과유무 무료 신청가능 트래픽 10,000', 'free'], ['이용료: 무료', 'free'], ['All endpoints are free to use', 'free'], ['유료가 아닙니다. 무료로 제공합니다', 'free'],
    ['무료 플랜 하루 1000건, 유료 플랜 월 9,900원. 신용카드 등록 없이 시작', 'free_tier_no_card'], ['Free plan. No credit card required. Pro $29', 'free_tier_no_card'],
    ['무료 플랜과 유료 플랜이 있습니다', 'unknown'], ['요청변수: serviceKey', 'unknown'], ['', 'unknown'],
    ['유료 서비스입니다', 'paid'], ['월 49,000원', 'paid'], ['무료 체험 30일', 'paid'], ['무료. 초과분은 자동 청구됩니다', 'paid'], ['Free tier, credit card required', 'paid'],
  ];
  for (const [text, cost] of cases) expect(costOnPage(text), text).toBe(cost);
});
