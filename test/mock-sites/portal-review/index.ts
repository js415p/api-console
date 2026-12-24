import { startPortal, type Portal, type PortalOptions } from '../portal-basic/index.ts';

/** 신청 후 관리자 승인 대기. finishReview를 부르면 키가 보인다. */
export const startReviewPortal = (options: PortalOptions = {}): Promise<Portal> => startPortal({ ...options, review: true });
