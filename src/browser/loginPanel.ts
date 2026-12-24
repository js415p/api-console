import type { Page } from 'playwright';
import type { PanelKey } from '../shared/types.ts';
import { originOf, type BrowserSession } from './session.ts';

// 작업용 Chrome의 실제 로그인 영역만 잘라 보여주고 입력을 전달한다(docs/SECURITY.md 4장).
// 그림과 입력은 메모리에서만 다룬다. 기록하거나 오류 문구에 넣지 않는다.

/** 화면 왼쪽 위를 기준으로 한 CSS 픽셀 */
export interface Area { x: number; y: number; width: number; height: number }
export interface PanelFrame { id: number; origin: string; width: number; height: number; image: string }

const PANEL_KEYS: Record<PanelKey, string> = {
  Backspace: 'Backspace', Delete: 'Delete', Tab: 'Tab', ShiftTab: 'Shift+Tab', Enter: 'Enter', Home: 'Home', End: 'End',
  ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', SelectAll: 'ControlOrMeta+a',
};

/** 페이지 안에서 실행된다. 확실하지 않으면 null을 돌려준다. focused면 지금 글자를 받을 입력란이 영역 안에 있는지도 본다. */
function locate({ scroll, focused }: { scroll: boolean; focused: boolean }): Area | null {
  const visible = (el: Element) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const passwords = [...document.querySelectorAll<HTMLInputElement>('input[type=password]')].filter(visible);
  const [password] = passwords;
  // 비밀번호 칸이 둘 이상이면 회원가입이나 비밀번호 변경이다.
  if (!password || passwords.length !== 1) return null;
  const inputs = 'input:not([type=hidden]):not([type=password]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]):not([type=image])';
  const buttons = 'button,input[type=submit],input[type=button],input[type=image],[role=button],a[href],[onclick]';
  const needed = password.form ? [...password.form.querySelectorAll('input:not([type=hidden]),select,textarea,img,canvas')].filter(visible) : [];
  const has = (el: Element, selector: string) => [...el.querySelectorAll(selector)].some(visible);

  let box: Element | null = password.parentElement;
  while (box && !(has(box, inputs) && has(box, buttons) && needed.every((n) => box?.contains(n)))) box = box.parentElement;
  if (!box || box === document.body || box === document.documentElement) return null;
  if (box.querySelector('nav,header,footer,main') || (box as HTMLElement).innerText.length > 1500) return null;

  let r = box.getBoundingClientRect();
  const inside = () => r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  if (!inside() && scroll) {
    box.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    r = box.getBoundingClientRect();
  }
  if (!inside() || r.width < 100 || r.height < 16) return null;
  // 다른 것이 위에 덮여 있으면 그 글자가 그림에 들어간다.
  for (const fx of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    for (const fy of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const top = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy);
      if (!top || !box.contains(top)) return null;
    }
  }
  if (focused) {
    const active = document.activeElement;
    if (!active || !box.contains(active) || !(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)) return null;
  }
  // 경계에 걸친 바깥 픽셀이 들어가지 않게 안쪽으로 맞춘다.
  const [x, y] = [Math.ceil(r.left), Math.ceil(r.top)];
  return { x, y, width: Math.floor(r.right) - x, height: Math.floor(r.bottom) - y };
}

/** 주 화면의 로그인 영역. iframe 안의 로그인은 실제 출처가 달라질 수 있어 다루지 않는다. */
export async function findLoginArea(page: Page): Promise<Area | null> {
  return page.evaluate(locate, { scroll: true, focused: false }).catch(() => null);
}

const same = (a: Area, b: Area) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Shown extends PanelFrame { page: Page; url: string; area: Area }

export class LoginPanel {
  readonly #session: BrowserSession;
  readonly #onFrame: (frame: PanelFrame | null) => void;
  readonly #intervalMs: number;
  #active = false;
  #shown: Shown | null = null;
  #lastId = 0;
  // 배치가 바뀐 뒤 처음 만든 그림의 번호. 그보다 앞선 그림에서 누른 위치는 믿을 수 없다.
  #layout = { key: '', since: 0 };
  #queue: Promise<void> = Promise.resolve();
  #loop: Promise<void> = Promise.resolve();

  /** onFrame은 그림이 달라질 때 부른다. 로그인 영역을 더는 찾을 수 없으면 null을 넘기고 멈춘다. */
  constructor(session: BrowserSession, onFrame: (frame: PanelFrame | null) => void, options: { intervalMs?: number } = {}) {
    this.#session = session;
    this.#onFrame = onFrame;
    this.#intervalMs = options.intervalMs ?? 250;
  }

  get frame(): PanelFrame | null {
    return this.#shown && { id: this.#shown.id, origin: this.#shown.origin, width: this.#shown.width, height: this.#shown.height, image: this.#shown.image };
  }

  start(): void {
    if (this.#active) return;
    this.#active = true;
    this.#loop = this.#watch();
  }

  /** 끝나면 이미 받은 입력도 버린다. */
  async stop(): Promise<void> {
    this.#active = false;
    this.#shown = null;
    await Promise.all([this.#loop, this.#queue]);
  }

  async #watch() {
    let missingSince: number | null = null;
    while (this.#active) {
      const found = await this.#capture();
      // 이동하는 동안에는 잠깐 사라질 수 있다.
      if (found) missingSince = null;
      else missingSince ??= Date.now();
      if (this.#active && missingSince !== null && Date.now() - missingSince > 2000) {
        this.#active = false;
        this.#shown = null;
        this.#onFrame(null);
        return;
      }
      await sleep(this.#intervalMs);
    }
  }

  async #capture(): Promise<boolean> {
    try {
      const page = this.#session.page;
      const url = page.url();
      const area = await findLoginArea(page);
      if (!area) return false;
      const image = (await page.screenshot({ clip: area, scale: 'device', caret: 'initial', timeout: 5000 })).toString('base64');
      // 찍는 사이 화면이 움직였으면 영역 밖이 찍혔을 수 있어 버린다.
      const after = await page.evaluate(locate, { scroll: false, focused: false });
      if (!after || !same(area, after) || page.url() !== url || !this.#active) return true;
      const old = this.#shown;
      if (old && old.image === image && same(old.area, area) && old.url === url && old.page === page) return true;
      this.#shown = { id: ++this.#lastId, origin: originOf(url), width: area.width, height: area.height, image, page, url, area };
      const key = JSON.stringify([url, area]);
      if (this.#layout.key !== key) this.#layout = { key, since: this.#lastId };
      const frame = this.frame;
      if (frame) this.#onFrame(frame);
      return true;
    } catch {
      return false;
    }
  }

  // 입력은 받은 순서대로 하나씩 처리한다. 실패해도 내용을 밖으로 내보내지 않는다.
  #enqueue(run: (page: Page) => Promise<void>): Promise<void> {
    this.#queue = this.#queue.then(async () => {
      if (!this.#active) return;
      try {
        await run(this.#session.page);
      } catch {
        // 화면이 바뀌었거나 닫혔다. 다음 그림에서 사용자가 확인한다.
      }
    });
    return this.#queue;
  }

  /** x, y는 그림 안의 위치(0~1). 보는 쪽의 배율과 상관없다. */
  pointer(frameId: number, x: number, y: number): Promise<void> {
    return this.#enqueue(async (page) => {
      const shown = this.#shown;
      if (!shown || !(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return;
      const now = await page.evaluate(locate, { scroll: false, focused: false });
      // 사용자가 보고 누른 그림과 지금 화면의 배치가 다르면 누르지 않는다.
      // 커서 깜빡임처럼 배치가 같은 새 그림은 괜찮다.
      if (frameId > shown.id || frameId < this.#layout.since || !now || !same(now, shown.area) || shown.page !== page || shown.url !== page.url()) return;
      await page.mouse.click(now.x + Math.min(x * now.width, now.width - 1), now.y + Math.min(y * now.height, now.height - 1));
    });
  }

  text(text: string): Promise<void> {
    return this.#enqueue(async (page) => {
      const clean = text.replace(/\p{Cc}/gu, '');
      if (!clean || !(await page.evaluate(locate, { scroll: false, focused: true }))) return;
      // 한 글자씩 누르는 것은 키 입력을 살피는 사이트를 위해서다. 자판에 없는 글자는 그대로 넣는다.
      if (clean.length === 1) await page.keyboard.type(clean);
      else await page.keyboard.insertText(clean);
    });
  }

  key(key: PanelKey): Promise<void> {
    return this.#enqueue(async (page) => {
      if (await page.evaluate(locate, { scroll: false, focused: false })) await page.keyboard.press(PANEL_KEYS[key]);
    });
  }
}
