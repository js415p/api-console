import type { ConsoleMessage, PanelInput, PanelMessage } from '../../src/shared/types.ts';

export type Message = ConsoleMessage | PanelMessage;
type Listener = (message: Message) => void;

// 로그인 그림과 입력은 이 통로로만 지나간다. 저장하지 않고, React 상태에도 넣지 않는다.
class Socket {
  readonly #listeners = new Set<Listener>();
  readonly #states = new Set<(online: boolean) => void>();
  #ws: WebSocket | null = null;
  #lastPanel: PanelMessage | null = null; // 패널이 늦게 그려져도 지금 화면을 보여주기 위한 마지막 상태

  open() {
    const ws = new WebSocket(`ws://${location.host}/ws`);
    this.#ws = ws;
    ws.addEventListener('open', () => this.#online(true));
    ws.addEventListener('close', () => {
      this.#lastPanel = null;
      this.#online(false);
      setTimeout(() => this.open(), 1500);
    });
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as Message;
      if (message.type === 'login.closed') this.#lastPanel = null;
      else if (message.type === 'login.frame' || message.type === 'login.window') this.#lastPanel = message;
      for (const listener of this.#listeners) listener(message);
    });
  }

  #online(online: boolean) {
    for (const listener of this.#states) listener(online);
  }

  listen(listener: Listener): () => void {
    this.#listeners.add(listener);
    if (this.#lastPanel) listener(this.#lastPanel);
    return () => { this.#listeners.delete(listener); };
  }

  onState(listener: (online: boolean) => void): () => void {
    this.#states.add(listener);
    return () => { this.#states.delete(listener); };
  }

  send(message: PanelInput) {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(message));
  }
}

export const socket = new Socket();
