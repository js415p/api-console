// 안전 규칙. 모델의 판단이 아니라 이 코드가 최종 결정권을 가집니다.

// 이 이름의 버튼만 승인 없이 누를 수 있습니다. 목록에 없으면 전부 사용자에게 묻습니다.
const SAFE_BUTTON =
  /^(검색|조회|조회하기|상세보기|자세히 ?보기|더보기|펼치기|접기|닫기|이전|다음|목록|목록으로 돌아가기|오픈 ?API|마이페이지|상세기능( 선택됨)?|전체메뉴 ?(열기|닫기)|\d{1,3})$/;
const CONSENT = /동의|약관|agree|consent|terms/i;
const SECRET_FIELD = /비밀번호|password|passwd|주민등록|카드 ?번호|계좌|인증번호|보안문자|captcha|otp/i;

export function isAllowedUrl(site, raw) {
  try {
    const url = new URL(raw);
    return url.protocol === site.protocol && site.hosts.includes(url.host) && !url.username && !site.loginUrl.test(raw);
  } catch {
    return false;
  }
}

export function clickNeedsApproval(el) {
  return !SAFE_BUTTON.test(el.label.trim());
}

// 라벨을 읽지 못한 체크박스도 무엇인지 알 수 없으므로 승인을 받습니다.
export function checkNeedsApproval(el) {
  return !el.label.trim() || CONSENT.test(el.label) || CONSENT.test(el.name);
}

export function isSecretField(el) {
  return el.type === 'password' || SECRET_FIELD.test(`${el.label} ${el.name}`);
}

const looksSecret = (s) => /\d/.test(s) && /[A-Za-z]/.test(s);

// 모델에 보내기 전에 키, 이메일, 전화번호를 가립니다.
export function redact(text, knownKeys = []) {
  let out = String(text ?? '');
  for (const key of knownKeys) {
    for (const form of [key, encodeURIComponent(key)]) out = out.replaceAll(form, '[키 가림]');
  }
  return out
    .split(/(https?:\/\/[^\s"'<>]+)/)
    .map((part, i) => (i % 2 ? redactUrl(part) : redactPlain(part)))
    .join('');
}

function redactPlain(text) {
  return text
    .replace(/[A-Za-z0-9+/%_=-]{32,}/g, (m) => (looksSecret(m) ? '[키 가림]' : m))
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[이메일 가림]')
    .replace(/01[016789][-. ]?\d{3,4}[-. ]?\d{4}/g, '[전화번호 가림]');
}

function redactUrl(raw) {
  const cut = raw.search(/[?#]/);
  const path = cut < 0 ? raw : raw.slice(0, cut);
  const rest = cut < 0 ? '' : raw.slice(cut);
  const cleanPath = path
    .split('/')
    .map((s) => (s.length >= 32 && looksSecret(s) ? '[키 가림]' : s))
    .join('/');
  return cleanPath + rest.replace(/=([^&#]{20,})/g, (m, v) => (looksSecret(v) ? '=[키 가림]' : m));
}
