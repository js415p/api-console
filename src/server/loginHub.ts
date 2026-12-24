import { LoginPanel } from '../browser/loginPanel.ts';
import type { BrowserSession } from '../browser/session.ts';
import type { PanelInput, PanelMessage, UserWait } from '../shared/types.ts';

type LoginWait = Extract<UserWait, { kind: 'login' | 'takeover' }>;
interface Current { wait: Extract<LoginWait, { kind: 'login' }>; panel: LoginPanel | null; cancel: () => void }

/** 로그인 대기 하나를 화면들과 이어 준다. 그림과 입력을 저장하거나 기록하지 않는다. */
export class LoginHub {
  readonly #session: () => BrowserSession;
  readonly #viewers = new Set<(message: PanelMessage) => void>();
  #current: Current | null = null;
  #last: PanelMessage | null = null;   // 나중에 열린 화면에 보여줄 마지막 상태

  constructor(session: BrowserSession | (() => BrowserSession)) {
    this.#session = typeof session === 'function' ? session : () => session;
  }

  /** 화면을 연결한다. 돌려준 함수를 부르면 끊는다. */
  connect(send: (message: PanelMessage) => void): () => void {
    this.#viewers.add(send);
    if (this.#last) send(this.#last);
    return () => this.#viewers.delete(send);
  }

  #send(message: PanelMessage) {
    this.#last = message.type === 'login.closed' ? null : message.type === 'login.notice' ? this.#last : message;
    for (const send of this.#viewers) send(message);
  }

  notify(text: string): void {
    if (this.#current) this.#send({ type: 'login.notice', text });
  }

  /** UserGateway.handoff의 로그인 부분. 완료는 에이전트가 감지해 signal로 알려 준다. */
  async handoff(wait: LoginWait, signal?: AbortSignal): Promise<'done' | 'cancelled'> {
    if (wait.kind !== 'login') throw new Error('로그인 대기만 처리합니다.');
    if (this.#current) throw new Error('이미 로그인 대기가 있습니다.');
    let cancel = () => {};
    const result = new Promise<'done' | 'cancelled'>((resolve) => {
      cancel = () => resolve('cancelled');
      if (signal?.aborted) resolve('done');
      signal?.addEventListener('abort', () => resolve('done'), { once: true });
    });
    const current: Current = { wait, panel: null, cancel };
    this.#current = current;
    if (wait.mode === 'panel') {
      current.panel = new LoginPanel(this.#session(), (frame) => {
        if (this.#current !== current) return;
        if (!frame) return this.#useWindow(current);
        const { id: frameId, ...rest } = frame;
        this.#send({ type: 'login.frame', waitId: wait.id, frameId, ...rest, ...this.#warning(current, frame.origin) });
      });
      current.panel.start();
    } else {
      this.#useWindow(current);
    }
    const answer = await result;
    this.#current = null;
    this.#send({ type: 'login.closed' });
    await current.panel?.stop();
    await this.#hide();
    return answer;
  }

  async #hide() {
    try {
      await this.#session().hide();
    } catch {
      // 창이 이미 닫혔다
    }
  }

  // 대기를 시작한 뒤 다른 출처로 옮겨 갔으면 그것도 알린다.
  #warning({ wait }: Current, origin: string): { warning?: string } {
    if (origin !== wait.origin) return { warning: `로그인 화면의 주소가 바뀌었습니다(처음: ${wait.origin}). 공식 주소가 맞는지 확인하세요.` };
    return wait.warning ? { warning: wait.warning } : {};
  }

  #useWindow(current: Current) {
    const { panel, wait } = current;
    current.panel = null;
    void panel?.stop();
    this.#send({ type: 'login.window', waitId: wait.id, origin: wait.origin, ...(wait.warning ? { warning: wait.warning } : {}) });
    void Promise.resolve().then(() => this.#session().show()).catch(() => {});
  }

  /** 지금 대기 중인 로그인의 입력만 받는다. 늦게 도착했거나 다른 대기의 입력은 버린다. */
  async receive(input: PanelInput): Promise<void> {
    const current = this.#current;
    if (!current || input.waitId !== current.wait.id) return;
    switch (input.type) {
      case 'login.cancel': return current.cancel();
      case 'login.window': return this.#useWindow(current);
      case 'login.pointer': return current.panel?.pointer(input.frameId, input.x, input.y);
      case 'login.text': return current.panel?.text(input.text);
      case 'login.key': return current.panel?.key(input.key);
    }
  }
}
