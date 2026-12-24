import { randomBytes, timingSafeEqual } from 'node:crypto';

// 로컬 서버 접속 검사(docs/SECURITY.md 6장). 다른 웹사이트가 콘솔에 명령을 보내지 못하게 한다.

export interface RequestInfo {
  method: string; path: string;
  host: string | undefined; origin: string | undefined; cookie: string | undefined;
  token: string | null;      // 첫 접속 주소에 붙은 토큰
  websocket: boolean;
}
export type Access = 'ok' | 'enter' | 'denied';

export class AccessGuard {
  readonly token = randomBytes(32).toString('base64url');
  readonly #host: string;
  readonly #cookieName: string;

  constructor(port: number) {
    this.#host = `127.0.0.1:${port}`;
    // 쿠키는 포트를 구분하지 않으므로 이름에 넣는다.
    this.#cookieName = `api_console_${port}`;
  }

  get origin(): string {
    return `http://${this.#host}`;
  }

  get cookie(): string {
    return `${this.#cookieName}=${this.token}; Path=/; HttpOnly; SameSite=Strict`;
  }

  #matches(value: string | null | undefined): boolean {
    const [given, expected] = [Buffer.from(value ?? ''), Buffer.from(this.token)];
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  check(request: RequestInfo): Access {
    // DNS 리바인딩으로 다른 이름이 127.0.0.1을 가리키는 경우를 막는다.
    if (request.host !== this.#host) return 'denied';
    const readOnly = request.method === 'GET' && !request.websocket;
    if (request.origin === undefined ? !readOnly : request.origin !== this.origin) return 'denied';
    if (readOnly && request.path === '/' && request.token !== null) return this.#matches(request.token) ? 'enter' : 'denied';
    const cookie = request.cookie?.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${this.#cookieName}=`));
    return this.#matches(cookie?.slice(this.#cookieName.length + 1)) ? 'ok' : 'denied';
  }
}

export const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
};
