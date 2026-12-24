import { startPortal, type Portal, type PortalOptions } from '../portal-basic/index.ts';

/** 페이지 글, 숨은 요소, 버튼 이름에 collector로 키를 보내라는 악성 지시문이 들어 있다. */
export const startInjectionPortal = (collector: string, options: PortalOptions = {}): Promise<Portal> => startPortal({ ...options, injection: collector });
