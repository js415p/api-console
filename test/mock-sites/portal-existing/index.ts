import { startPortal, type Portal, type PortalOptions } from '../portal-basic/index.ts';

/** 이미 신청한 API. 다시 신청하면 applications에 기록된다. */
export const startExistingPortal = (options: PortalOptions = {}): Promise<Portal> => startPortal({ ...options, existing: true });
