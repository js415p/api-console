import { useEffect, useRef, useState } from 'react';
import type { PanelInput, PanelKey, UserWait } from '../../src/shared/types.ts';
import { socket } from './socket.ts';

type LoginWait = Extract<UserWait, { kind: 'login' }>;
type Input = PanelInput extends infer T ? (T extends { waitId: string } ? Omit<T, 'waitId'> : never) : never;

const KEYS = new Set<string>(['Backspace', 'Delete', 'Enter', 'Home', 'End', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'] satisfies PanelKey[]);
const clamp = (n: number) => Math.min(1, Math.max(0, n));

/** 작업용 Chrome의 로그인 영역을 보여주고 입력을 그대로 전달한다. 입력은 상태에 두지 않고 보낸 뒤 바로 지운다. */
export function LoginPanel({ wait, onCancel }: { wait: LoginWait; onCancel: () => void }) {
  const image = useRef<HTMLImageElement>(null);
  const keys = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const [mode, setMode] = useState<'loading' | 'panel' | 'window'>('loading');
  const [origin, setOrigin] = useState(wait.origin);
  const [warning, setWarning] = useState(wait.warning);
  const [notice, setNotice] = useState('');
  const [large, setLarge] = useState(false);

  const send = (input: Input) => socket.send({ ...input, waitId: wait.id });
  const sendText = (text: string) => {
    for (let i = 0; i < text.length; i += 500) send({ type: 'login.text', text: text.slice(i, i + 500) });
  };
  const flush = () => {
    const input = keys.current;
    if (!input?.value) return;
    const text = input.value;
    input.value = '';
    sendText(text);
  };

  useEffect(() => socket.listen((message) => {
    if (message.type === 'login.notice') setNotice(message.text);
    if (message.type !== 'login.frame' && message.type !== 'login.window') return;
    if (message.waitId !== wait.id) return;
    setOrigin(message.origin);
    setWarning(message.warning);
    const img = image.current;
    if (message.type === 'login.window') {
      setMode('window');
      img?.removeAttribute('src');
      return;
    }
    setMode('panel');
    if (!img) return;
    img.width = message.width;
    img.height = message.height;
    img.src = `data:image/png;base64,${message.image}`;
    img.dataset.frame = String(message.frameId);
  }), [wait.id]);

  return (
    <div>
      <p>지금 로그인하는 곳 <strong className="origin" id="origin">{origin}</strong></p>
      {warning && <p className="warning" role="alert">{warning}</p>}
      <div className="row">
        {mode !== 'window' && <button type="button" className="plain" onClick={() => send({ type: 'login.window' })}>Chrome 창에서 열기</button>}
        {mode !== 'window' && <button type="button" className="plain" onClick={() => send({ type: 'login.window' })}>계정이 없어요</button>}
        {mode === 'panel' && <button type="button" className="plain" aria-pressed={large} onClick={() => setLarge(!large)}>{large ? '원래 크기' : '확대'}</button>}
        <button type="button" className="plain" onClick={onCancel}>작업 중단</button>
      </div>
      {mode === 'loading' && <p>로그인 화면을 가져오는 중입니다.</p>}
      {mode === 'window' && <p>작업용 Chrome 창에서 로그인하거나 가입해 주세요. 끝나면 자동으로 이어집니다.</p>}
      <div className={`stage${large ? ' large' : ''}`} hidden={mode !== 'panel'}>
        <img
          id="screen" ref={image} data-ready={mode === 'panel'} draggable={false}
          alt="실제 로그인 화면. 화면 낭독기를 쓰신다면 Chrome 창에서 열기를 눌러 주세요."
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            send({ type: 'login.pointer', frameId: Number(e.currentTarget.dataset.frame), x: clamp((e.clientX - box.left) / box.width), y: clamp((e.clientY - box.top) / box.height) });
            keys.current?.focus({ preventScroll: true });
          }}
        />
        {/* 한글 입력기를 쓰려면 실제 입력란이 필요하다. 보이지 않게 두고 받은 글자를 바로 지운다. */}
        <input
          id="keys" ref={keys} type="text" aria-label="로그인 화면에 입력" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
          data-1p-ignore data-lpignore="true"
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={() => {
            composing.current = false;
            flush();
          }}
          onInput={() => { if (!composing.current) flush(); }}
          onPaste={(e) => {
            e.preventDefault();
            sendText(e.clipboardData.getData('text/plain'));
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || composing.current) return;
            let key: PanelKey | null = null;
            if (e.key === 'Tab') key = e.shiftKey ? 'ShiftTab' : 'Tab';
            else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') key = 'SelectAll';
            else if (KEYS.has(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) key = e.key as PanelKey;
            if (!key) return;
            e.preventDefault();
            send({ type: 'login.key', key });
          }}
        />
      </div>
      {mode === 'panel' && <p className="hint">그림 속 입력란을 누른 뒤 입력하세요. 비밀번호는 저장하지 않고 AI에도 보내지 않습니다.</p>}
      {notice && <p className="notice" role="status" id="notice">사이트 알림: {notice}</p>}
    </div>
  );
}
