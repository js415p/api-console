import type { Page } from 'playwright';

/** normal이 아니면 모델을 부르지 않는다(docs/SECURITY.md 4장). */
export type ScreenKind = 'normal' | 'login' | 'captcha' | 'identity' | 'payment';

// 주소의 마지막 조각 전체가 로그인일 때만 본다. login-guide 같은 안내 문서는 해당하지 않는다.
const LOGIN_PATH = /(^|\/)(log-?in|sign-?in)(form|page|view)?(\.\w+)?\/?$/i;
const LOGIN_HOST = /^(auth|login|signin|sso|accounts?)\./i;

/** 페이지 안에서 실행된다. 입력란의 값은 읽지 않는다. */
function inspectFrame(): Exclude<ScreenKind, 'normal'> | null {
  const visible = (el: Element) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const roots: (Document | ShadowRoot)[] = [document];
  const find = (selector: string) => roots.flatMap((r) => [...r.querySelectorAll(selector)]).filter(visible);
  for (const root of roots) {
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  }
  if (find('input[type=password]').length) return 'login';

  const captcha = 'iframe[src*=captcha i],[id*=captcha i],[class*=captcha i],img[alt*=보안문자],input[placeholder*=보안문자],input[aria-label*=보안문자]';
  if (find(captcha).some((el) => el.getBoundingClientRect().height > 20 && !el.closest('.grecaptcha-badge'))) return 'captcha';

  const fields = find('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button])') as HTMLInputElement[];
  const describe = (el: HTMLInputElement) =>
    [...(el.labels ?? [])].map((l) => l.innerText).concat(el.getAttribute('aria-label') ?? '', el.placeholder, el.title).join(' ').replace(/\s+/g, '');
  if (fields.some((el) => /\bcc-/.test(el.autocomplete) || /카드번호|cardnumber/i.test(describe(el)))) return 'payment';
  if (fields.some((el) => /one-time-code/.test(el.autocomplete) || /인증번호|인증코드|verificationcode/i.test(describe(el)))) return 'identity';
  return null;
}

/** 다른 출처의 iframe까지 살펴본다. 주 화면을 검사하지 못하면 예외를 던진다. */
export async function detectScreen(page: Page): Promise<ScreenKind> {
  const url = URL.canParse(page.url()) ? new URL(page.url()) : null;
  if (url && (LOGIN_PATH.test(url.pathname) || LOGIN_HOST.test(url.hostname))) return 'login';
  const main = await page.mainFrame().evaluate(inspectFrame);
  if (main) return main;
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    try {
      const kind = await frame.evaluate(inspectFrame);
      if (kind && (await (await frame.frameElement()).isVisible())) return kind;
    } catch {
      // 검사하는 사이 사라진 iframe
    }
  }
  return 'normal';
}
