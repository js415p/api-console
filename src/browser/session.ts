import fs from 'node:fs';
import { chromium, type BrowserContext, type Dialog, type ElementHandle, type Page } from 'playwright';
import { UserError } from '../shared/errors.ts';
import { detectScreen, type ScreenKind } from './human.ts';
import { describeNow, fieldsNow, takeSnapshot, type ElementRef, type PageElement, type Snapshot } from './snapshot.ts';

export interface ViewElement extends PageElement { ref: number }
export interface PageView { url: string; title: string; text: string; elements: ViewElement[] }
export interface Inspection { url: string; element: PageElement; fields: PageElement[] }
export interface DialogInfo { type: string; message: string; origin: string }
export type DialogAnswer = { accept: boolean; text?: string };
export interface OpenOptions {
  profileDir: string; headless?: boolean; executablePath?: string;
  /** 창을 화면 밖에 두고, 사용자가 직접 조작할 때만 보여준다 */
  hidden?: boolean;
}

const OFFSCREEN = { left: -32000, top: -32000 };
const ONSCREEN = { left: 60, top: 40, width: 1280, height: 860 };

const ACTION_MS = 5000;
const POPUP_MS = 15_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class BrowserClosedError extends Error {
  constructor() {
    super('작업용 Chrome 창이 닫혔습니다.');
  }
}

/** 작업용 Chrome 하나. 규칙을 판단하지 않는다. 정책을 통과한 동작만 agent가 부른다. */
export class BrowserSession {
  /** 확인창에 답하는 함수. 정하지 않으면 알림만 닫고 나머지는 거절한다. */
  onDialog: (dialog: DialogInfo, closed: AbortSignal) => Promise<DialogAnswer> = (d) => Promise.resolve({ accept: d.type === 'alert' });
  /** 중단되면 이후 모든 조작이 실패한다. */
  signal: AbortSignal | undefined;

  readonly #context: BrowserContext;
  #page: Page | null;
  #snapshot: Snapshot | null = null;
  #refs = new Map<number, ElementRef>();
  #lastRef = 0; // 화면을 다시 읽어도 이어서 매겨, 지난 번호가 다른 요소를 가리키지 않는다
  #dialogs: string[] = [];
  #openDialogs = 0;
  #dialogCount = 0;
  readonly #dialogWaits = new Map<Page, (accepted: boolean) => void>();
  #openingSince: number[] = []; // 열리기 시작했지만 아직 첫 응답이 없는 새 창
  readonly #closed = new AbortController();

  static async open({ profileDir, headless = false, executablePath, hidden = false }: OpenOptions): Promise<BrowserSession> {
    fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
    const args = hidden && !headless ? [`--window-position=${OFFSCREEN.left},${OFFSCREEN.top}`, `--window-size=${ONSCREEN.width},${ONSCREEN.height}`] : [];
    const options = { headless, viewport: null, acceptDownloads: false, args };
    const tries = executablePath ? [{ executablePath }] : [{ channel: 'chrome' }, {}];
    for (const choice of tries) {
      try {
        const session = new BrowserSession(await chromium.launchPersistentContext(profileDir, { ...options, ...choice }), hidden && !headless);
        await session.hide();
        return session;
      } catch {
        // 다음 방법을 시도한다
      }
    }
    throw new UserError('작업용 Chrome을 열지 못했습니다. 이미 열린 작업용 창을 닫고, Chrome이 없다면 `npx playwright install chromium`을 실행하세요.', 'browser', 500);
  }

  readonly #hidden: boolean;

  private constructor(context: BrowserContext, hidden: boolean) {
    this.#context = context;
    this.#hidden = hidden;
    this.#page = context.pages()[0] ?? null;
    for (const page of context.pages()) this.#watch(page);
    context.on('close', () => { this.#closed.abort(); });
    context.on('page', (page) => {
      this.#openingSince.shift();
      this.#page = page;
      this.#watch(page);
    });
  }

  #watch(page: Page) {
    page.on('close', () => {
      if (this.#page === page) this.#page = this.#context.pages().at(-1) ?? null;
      // macOS에서는 창을 모두 닫아도 Chrome이 남아 있다.
      if (!this.#page) this.#closed.abort();
    });
    page.on('dialog', (dialog) => void this.#answer(page, dialog));
    // 사용자가 Chrome 창의 확인창을 직접 누른 것은 Playwright가 알려 주지 않는다.
    void this.#context.newCDPSession(page).then(async (cdp) => {
      cdp.on('Page.javascriptDialogClosed', ({ result }) => this.#dialogWaits.get(page)?.(result));
      // Playwright는 새 창의 첫 응답이 온 뒤에야 알려 준다. 그 전에 이전 화면을 읽고 다시 누르지 않게 먼저 알아 둔다.
      cdp.on('Page.windowOpen', () => { this.#openingSince.push(Date.now()); });
      await cdp.send('Page.enable');
    }).catch(() => {});
  }

  async #answer(page: Page, dialog: Dialog) {
    this.#openDialogs++;
    this.#dialogCount++;
    const [type, message] = [dialog.type(), dialog.message()];
    const closed = new AbortController();
    const byHand = new Promise<DialogAnswer>((resolve) => {
      this.#dialogWaits.set(page, (accept) => {
        closed.abort();
        resolve({ accept });
      });
    });
    let answer: DialogAnswer = { accept: false };
    try {
      answer = await Promise.race([this.onDialog({ type, message, origin: originOf(page.url()) }, closed.signal), byHand]);
      if (closed.signal.aborted) answer = await byHand;
    } catch {
      // 답을 받지 못하면 거절이다
    }
    this.#dialogWaits.delete(page);
    this.#dialogs.push(`${message} (${type === 'alert' ? '알림' : answer.accept ? '사용자가 수락' : '사용자가 거절'})`);
    await (answer.accept ? dialog.accept(answer.text) : dialog.dismiss()).catch(() => {}); // 사용자가 창에서 먼저 답했을 수 있다
    this.#openDialogs--;
  }

  async #dialogsClosed() {
    while (this.#openDialogs > 0) await sleep(50);
  }

  /** 새 창이 끝내 열리지 않으면 원래 화면에서 이어간다. */
  async #windowsOpened() {
    while (this.#openingSince.length && this.isOpen && !this.signal?.aborted) {
      this.#openingSince = this.#openingSince.filter((from) => Date.now() - from < POPUP_MS);
      if (this.#openingSince.length) await sleep(50);
    }
  }

  get isOpen(): boolean {
    return !this.#closed.signal.aborted;
  }

  /** 창이 닫히면 중단된다. 사용자의 답을 기다리는 동안에도 바로 알 수 있다. */
  get closed(): AbortSignal {
    return this.#closed.signal;
  }

  /** 사람이 직접 조작하는 화면과 테스트에서만 쓴다. */
  get page(): Page {
    if (!this.#page || this.#page.isClosed()) throw new BrowserClosedError();
    return this.#page;
  }

  get url(): string {
    return this.page.url();
  }

  async #place(bounds: { left: number; top: number; width?: number; height?: number }) {
    const page = this.page;
    const cdp = await this.#context.newCDPSession(page);
    try {
      const { windowId } = await cdp.send('Browser.getWindowForTarget');
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
      await cdp.send('Browser.setWindowBounds', { windowId, bounds });
    } finally {
      await cdp.detach().catch(() => {});
    }
  }

  /** 사용자가 볼 수 있게 창을 화면 안, 맨 앞으로 가져온다. */
  async show(): Promise<void> {
    if (this.#hidden) await this.#place(ONSCREEN).catch(() => {});
    await this.page.bringToFront();
  }

  /** 숨길 수 없는 환경이면 보이는 채로 둔다. */
  async hide(): Promise<void> {
    if (this.#hidden) await this.#place(OFFSCREEN).catch(() => {});
  }

  takeDialogs(): string[] {
    return this.#dialogs.splice(0);
  }

  async settle(ms: number): Promise<void> {
    await sleep(ms);
    await this.#dialogsClosed();
    await this.#windowsOpened();
    await this.page.waitForLoadState('domcontentloaded', { timeout: 15_000 }).catch(() => {});
  }

  // 페이지가 이동하는 순간에는 읽기가 실패할 수 있다.
  async #retry<T>(run: () => Promise<T>): Promise<T> {
    for (let left = 10; ; left--) {
      await this.#dialogsClosed();
      try {
        return await run();
      } catch (error) {
        if (!this.#page || this.#page.isClosed()) throw new BrowserClosedError();
        if (left <= 0) throw error;
        await sleep(200);
      }
    }
  }

  screen(): Promise<ScreenKind> {
    return this.#retry(() => detectScreen(this.page));
  }

  /** 화면을 읽고 번호를 새로 매긴다. 이전 번호는 모두 무효가 된다. */
  async read(): Promise<PageView> {
    this.forget();
    return this.#retry(async () => {
      const page = this.page;
      const url = page.url();
      const snapshot = await takeSnapshot(page);
      if (page.url() !== url) throw new Error('읽는 동안 화면이 이동했습니다.');
      this.#snapshot = snapshot;
      const elements = snapshot.elements.map(({ ref: target, element }) => {
        const ref = ++this.#lastRef;
        this.#refs.set(ref, target);
        return { ...element, ref };
      });
      return { url, title: snapshot.title, text: snapshot.text, elements };
    });
  }

  forget(): void {
    for (const frame of this.#snapshot?.frames ?? []) void frame.dispose().catch(() => {});
    this.#snapshot = null;
    this.#refs.clear();
  }

  /** 번호를 바꾸지 않고 그 요소와 입력값의 지금 상태를 다시 읽는다. */
  async inspect(ref: number): Promise<Inspection | null> {
    await this.#dialogsClosed();
    const target = this.#refs.get(ref);
    if (!target || !this.#snapshot) return null;
    const url = this.url;
    const [element, fields] = [await describeNow(target), await fieldsNow(this.#snapshot.frames)];
    return element && this.url === url ? { url, element, fields } : null;
  }

  async #act(run: () => Promise<unknown>): Promise<void> {
    this.signal?.throwIfAborted();
    const before = this.#dialogCount;
    try {
      await run();
    } catch (error) {
      // 누른 뒤 뜬 확인창에 사용자가 답하는 동안 제한 시간이 지난 경우. 동작은 이미 일어났다.
      if (this.#dialogCount === before) throw error;
    }
    await this.#dialogsClosed();
  }

  async #element(ref: number): Promise<ElementHandle<HTMLElement>> {
    const target = this.#refs.get(ref);
    const handle = await target?.frame.evaluateHandle((api, i) => api.els[i], target.index);
    const element = handle?.asElement();
    if (!element) throw new Error('요소가 없습니다.');
    return element as ElementHandle<HTMLElement>;
  }

  async goto(url: string): Promise<void> {
    await this.#act(() => this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 }));
  }

  /** 누를 수 있는 상태가 될 때까지 기다린다. 승인 직후의 확인과 클릭 사이를 짧게 하려고 먼저 부른다. */
  async prepareClick(ref: number): Promise<void> {
    await this.#act(async () => (await this.#element(ref)).click({ trial: true, timeout: ACTION_MS }));
  }

  async click(ref: number): Promise<void> {
    await this.#act(async () => (await this.#element(ref)).click({ timeout: ACTION_MS, noWaitAfter: true }));
  }

  async fill(ref: number, text: string): Promise<void> {
    await this.#act(async () => (await this.#element(ref)).fill(text, { timeout: ACTION_MS }));
  }

  async select(ref: number, option: string): Promise<void> {
    await this.#act(async () => (await this.#element(ref)).selectOption({ label: option }, { timeout: ACTION_MS }));
  }

  async setChecked(ref: number, checked: boolean): Promise<void> {
    // 꾸민 체크박스는 실제 입력란이 숨어 있어 마우스로 누를 수 없다.
    await this.#act(async () => (await this.#element(ref)).evaluate((el, want) => {
      if ((el as HTMLInputElement).checked !== want) el.click();
    }, checked));
  }

  /** 입력란과 읽을 수 없는 영역을 덮어서 찍는다. 글자에 비밀 값이 없는지는 부르는 쪽이 먼저 확인한다. */
  async screenshot(): Promise<Buffer> {
    this.signal?.throwIfAborted();
    const page = this.page;
    return page.screenshot({ type: 'png', scale: 'css', timeout: 10_000, mask: [page.locator('input, textarea, select, iframe, canvas, video, [contenteditable]')], maskColor: '#888888' });
  }

  close(): Promise<void> {
    return this.#context.close();
  }
}

export const originOf = (url: string): string => (URL.canParse(url) ? new URL(url).origin : 'null');
