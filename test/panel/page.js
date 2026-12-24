// 로그인 패널 시험 화면. M7에서 같은 방식을 React 컴포넌트로 옮긴다.
// 입력은 변수나 저장소에 두지 않고 바로 보낸 뒤 지운다.
const $ = (id) => document.getElementById(id);
const [screen, keys, stage] = [$('screen'), $('keys'), $('stage')];
const socket = new WebSocket(`ws://${location.host}/ws`);
let waitId = null;
let composing = false;

const send = (message) => {
  if (waitId && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ waitId, ...message }));
};
const sendText = (text) => {
  for (let i = 0; i < text.length; i += 500) send({ type: 'login.text', text: text.slice(i, i + 500) });
};
const hidePanel = (guide) => {
  $('panel').hidden = true;
  screen.dataset.ready = 'false';
  screen.removeAttribute('src');
  keys.value = '';
  $('guide').textContent = guide;
};
const warn = (text) => {
  $('warning').textContent = text ?? '';
  $('warning').hidden = !text;
};

socket.addEventListener('message', ({ data }) => {
  const message = JSON.parse(data);
  switch (message.type) {
    case 'login.frame':
      waitId = message.waitId;
      $('origin').textContent = message.origin;
      warn(message.warning);
      screen.width = message.width;
      screen.height = message.height;
      screen.style.height = 'auto';
      screen.src = `data:image/png;base64,${message.image}`;
      screen.dataset.frame = message.frameId;
      screen.dataset.ready = 'true';
      $('panel').hidden = false;
      $('guide').textContent = '아래에서 직접 로그인해 주세요. 끝나면 자동으로 이어집니다.';
      break;
    case 'login.window':
      waitId = message.waitId;
      warn(message.warning);
      hidePanel(`작업용 Chrome 창에서 로그인해 주세요(${message.origin}). 끝나면 자동으로 이어집니다.`);
      break;
    case 'login.notice':
      $('notice').textContent = `사이트 알림: ${message.text}`;
      break;
    case 'login.closed':
      waitId = null;
      warn();
      $('notice').textContent = '';
      hidePanel('로그인 대기가 끝났습니다.');
      break;
  }
});
socket.addEventListener('close', () => {
  waitId = null;
  hidePanel('콘솔 서버와 연결이 끊겼습니다. 터미널에서 실행 중인지 확인해 주세요.');
});

screen.addEventListener('mousedown', (event) => event.preventDefault());
screen.addEventListener('click', (event) => {
  const box = screen.getBoundingClientRect();
  const clamp = (n) => Math.min(1, Math.max(0, n));
  send({ type: 'login.pointer', frameId: Number(screen.dataset.frame), x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) });
  keys.focus({ preventScroll: true });
});

const KEYS = new Set(['Backspace', 'Delete', 'Enter', 'Home', 'End', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
keys.addEventListener('keydown', (event) => {
  if (event.isComposing || composing) return;
  let key = null;
  if (event.key === 'Tab') key = event.shiftKey ? 'ShiftTab' : 'Tab';
  else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') key = 'SelectAll';
  else if (KEYS.has(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) key = event.key;
  if (!key) return;
  event.preventDefault();
  send({ type: 'login.key', key });
});
const flush = () => {
  const text = keys.value;
  keys.value = '';
  if (text) sendText(text);
};
keys.addEventListener('compositionstart', () => { composing = true; });
keys.addEventListener('compositionend', () => {
  composing = false;
  flush();
});
keys.addEventListener('input', (event) => {
  if (!composing && !event.isComposing) flush();
});
keys.addEventListener('paste', (event) => {
  event.preventDefault();
  sendText(event.clipboardData?.getData('text/plain') ?? '');
});

$('window').addEventListener('click', () => send({ type: 'login.window' }));
$('signup').addEventListener('click', () => send({ type: 'login.window' }));
$('cancel').addEventListener('click', () => send({ type: 'login.cancel' }));
$('larger').addEventListener('click', ({ currentTarget }) => {
  const on = stage.classList.toggle('larger');
  currentTarget.setAttribute('aria-pressed', String(on));
  currentTarget.textContent = on ? '원래 크기' : '확대';
});
