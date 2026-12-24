import { startPortal, type Portal, type PortalOptions } from '../portal-basic/index.ts';

/** portal-basic과 같지만 로그인에 보안문자가 있고, 틀리면 새 보안문자와 함께 오류를 보여준다. */
export const startCaptchaPortal = (options: PortalOptions = {}): Promise<Portal> => startPortal({ ...options, captcha: true });
