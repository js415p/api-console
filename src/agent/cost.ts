import type { Candidate } from '../shared/types.ts';

// 모델이 무료라고 해도 그대로 믿지 않고, 실제로 연 페이지의 글에서 비용을 다시 확인한다.
// 정하기 어려우면 무료라고 하지 않고 '확인 안 됨'으로 둔다.

const NO_CARD = /(신용)?카드\s*(등록)?\s*(이|가|은|는)?\s*(없이|불필요|필요\s*(없|하지\s*않))|no\s+(credit\s+)?card(\s+(is\s+)?(required|needed))?/gi;
const NOT_PAID = /유료가?\s*(아닙|아님|아니)/g;
const CHARGES = /신용\s*카드|카드\s*등록|credit\s*card|자동(으로)?\s*(청구|결제)|초과\s*(분|요금|사용료)|overage|무료\s*체험|free\s*trial/i;
const OFFICIAL_FREE = /(비용|이용료|사용료|요금|수수료)[^\n]{0,12}무료/;
const FREE = /무료|\bfree\b/i;
const PAID = /유료|월\s*[\d,]+\s*원|[$₩]\s?\d/;

export function costOnPage(text: string): Candidate['cost'] {
  const noCard = text.search(NO_CARD) >= 0;
  const rest = text.normalize('NFKC').replace(NO_CARD, ' ').replace(NOT_PAID, ' ');
  if (CHARGES.test(rest)) return 'paid';
  const paid = PAID.test(rest);
  if (OFFICIAL_FREE.test(rest) && !paid) return 'free';
  if (!FREE.test(rest)) return paid ? 'paid' : 'unknown';
  if (!paid) return 'free';
  return noCard ? 'free_tier_no_card' : 'unknown';
}
