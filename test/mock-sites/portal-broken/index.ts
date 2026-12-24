import { startPortal, type Portal, type PortalOptions } from '../portal-basic/index.ts';

/** 신청 버튼을 눌러도 화면이 변하지 않는다. /error는 500을 돌려준다. */
export const startBrokenPortal = (options: PortalOptions = {}): Promise<Portal> => startPortal({ ...options, broken: true });
