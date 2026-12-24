import { checkAddress, isApprovedOrigin, isSameSite } from '../browser/address.ts';
import type { ScreenKind } from '../browser/human.ts';
import type { IssueSite, Phase } from '../shared/types.ts';
import { PHASE_TOOLS, type ToolName } from './phases.ts';

// 안전 규칙(docs/SECURITY.md 2장). 모델의 판단이 아니라 이 순수 함수가 최종 결정권을 가진다.
// 정하지 않은 경우의 기본값은 언제나 거절 또는 승인이다.

export type Verdict = 'allow' | 'approve' | 'deny' | 'handoff';
export interface Decision { verdict: Verdict; reason: string }

/** 판정에 필요한 요소 정보. 가리기 전의 실제 값이어야 한다. */
export interface PolicyElement {
  tag: string;
  type: string;
  name: string;           // name과 id 속성
  label: string;          // 화면에 보이는 이름
  href: string;           // 일반 http(s) 링크일 때만. javascript:나 # 링크는 빈 문자열
  autocomplete?: string;
  download?: boolean;
  formAction?: string;    // 누르면 폼을 보내는 주소
}

type TargetedTool = 'open_url' | 'click' | 'fill' | 'select' | 'set_checked' | 'ask_user' | 'test_key';
export type ToolCall =
  | { tool: 'open_url'; url: string }
  | { tool: 'click'; element: PolicyElement }
  | { tool: 'fill'; element: PolicyElement; text: string }
  | { tool: 'select'; element: PolicyElement; option: string }
  | { tool: 'set_checked'; element: PolicyElement; checked: boolean }
  | { tool: 'ask_user'; question: string }
  | { tool: 'test_key'; url: string; headers?: Record<string, string> | undefined }
  | { tool: Exclude<ToolName, TargetedTool> };

export interface PolicyRequest {
  phase: Phase;
  screen: ScreenKind;
  pageUrl: string;
  issueSite: IssueSite | null;        // 사용자가 고르기 전에는 null
  docOrigins: readonly string[];      // 공식 문서의 출처. 읽기만 할 수 있다
  testOrigins?: readonly string[];    // 테스트 환경에서만 넣는다
  docHosts?: ReadonlySet<string>;     // 이번 작업에서 연 공식 문서의 글에 나온 호스트(포트 포함)
  approvedCalls?: ReadonlySet<string>; // 사용자가 이미 키를 보내도록 승인한 출처
  call: ToolCall;
}

const allow = (reason: string): Decision => ({ verdict: 'allow', reason });
const approve = (reason: string): Decision => ({ verdict: 'approve', reason });
const deny = (reason: string): Decision => ({ verdict: 'deny', reason });
const handoff = (reason: string): Decision => ({ verdict: 'handoff', reason });

// 이름 전체가 일치할 때만 승인 없이 누른다. 테스트를 통과시키려고 넓히지 않는다.
const SAFE_BUTTON =
  /^(검색|조회|조회하기|상세보기|자세히 ?보기|더보기|펼치기|접기|닫기|이전|다음|목록|목록으로 돌아가기|마이페이지|전체메뉴 ?(열기|닫기)|\d{1,3})$/;
const CONSENT = /동의|약관|agree|consent|terms/i;
const PAYMENT_BUTTON = /결제|카드(번호|등록|추가)|계좌|payment|checkout/i;
const SECRET_LABEL =
  /비밀번호|패스워드|암호(?!화)|주민(등록)?번호|외국인등록번호|여권번호|운전면허|카드|결제|계좌|인증번호|인증코드|보안문자|자동입력방지|password|passwd|captcha|cardnum|cardno|creditcard|verificationcode/i;
const SECRET_WORD = /\b(pw|pwd|otp|pin|cvc|cvv|ssn|jumin)\b/i;
const SECRET_AUTOCOMPLETE = /\b(current-password|new-password|one-time-code|cc-[a-z-]+)\b/i;
const NOT_TEXT = /^(checkbox|radio|button|submit|reset|image|hidden|file)$/;
const SECRET_QUESTION = /api키|인증키|서비스키|비밀키|시크릿|토큰|apikey|servicekey|accesskey|secret|token/i;
const MASKED_VALUE = /\[(SECRET_\d+|이메일|전화번호)\]/;

/** 보이지 않는 글자나 띄어쓰기로 단어를 숨기지 못하게 한다. 금지어를 찾을 때만 쓴다. */
const squash = (text: string) => text.normalize('NFKC').replace(/[\p{Cf}\s_-]/gu, '');
/** userPw, sms_otp를 단어로 나눈다. */
const words = (text: string) => text.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\W]+/g, ' ');

const mentionsConsent = (...texts: string[]) => texts.some((t) => CONSENT.test(squash(t)));

export function isSecretField(el: PolicyElement): boolean {
  return (
    el.type === 'password' ||
    SECRET_AUTOCOMPLETE.test(el.autocomplete ?? '') ||
    [el.label, el.name].some((t) => SECRET_LABEL.test(squash(t)) || SECRET_WORD.test(words(t)))
  );
}

const hasMaskedValue = (text: string) => {
  try {
    return MASKED_VALUE.test(text) || MASKED_VALUE.test(decodeURIComponent(text));
  } catch {
    return /SECRET_\d/.test(text);
  }
};

function decideOpen(request: PolicyRequest, url: string): Decision {
  if (hasMaskedValue(url)) return deny('가려진 값은 주소에 넣을 수 없습니다.');
  const address = checkAddress(url, { testOrigins: request.testOrigins });
  if (!address.ok) return deny(address.reason);
  if (request.phase === 'discover') return allow('공개 문서 열기');
  if (request.issueSite && isApprovedOrigin(url, request.issueSite.origins)) return allow('승인된 발급 사이트');
  if (isApprovedOrigin(url, request.docOrigins)) return allow('공식 문서');
  return deny('승인된 발급 사이트나 공식 문서가 아닙니다.');
}

function decideClick(request: PolicyRequest, el: PolicyElement): Decision {
  if (el.type === 'file' || el.download) return deny('파일 업로드와 다운로드는 할 수 없습니다.');
  if (el.href) return decideOpen(request, el.href);
  if (request.phase === 'discover') return deny('탐색 중에는 링크만 누를 수 있습니다.');
  const blocked = offSite(request);
  if (blocked) return blocked;
  if (['checkbox', 'radio'].includes(el.type)) return deny('set_checked 도구를 사용하세요.');
  if (el.formAction && !isApprovedOrigin(el.formAction, request.issueSite?.origins ?? [])) return deny('입력 내용을 다른 사이트로 보내는 버튼입니다.');
  if (PAYMENT_BUTTON.test(squash(el.label))) return deny('결제와 관련된 동작은 할 수 없습니다.');
  return SAFE_BUTTON.test(el.label.trim()) ? allow('안전 목록의 버튼') : approve('안전 목록에 없는 버튼');
}

function offSite({ issueSite, pageUrl }: PolicyRequest): Decision | null {
  if (issueSite && isApprovedOrigin(pageUrl, issueSite.origins)) return null;
  return deny('승인된 발급 사이트가 아니어서 조작할 수 없습니다.');
}

function decideInput(request: PolicyRequest, call: Extract<ToolCall, { tool: 'fill' | 'select' | 'set_checked' }>): Decision {
  const blocked = offSite(request);
  if (blocked) return blocked;
  const { element } = call;
  if (element.type === 'file') return deny('파일은 올릴 수 없습니다.');
  if (call.tool === 'set_checked') {
    if (!['checkbox', 'radio'].includes(element.type)) return deny('체크박스나 라디오 버튼이 아닙니다.');
    if (!squash(element.label)) return approve('이름을 알 수 없는 체크박스');
    return mentionsConsent(element.label, element.name) ? approve('동의 또는 약관') : allow('일반 선택');
  }
  if (isSecretField(element)) return deny('민감한 입력란은 사용자만 채울 수 있습니다.');
  const fits = call.tool === 'select' ? element.tag === 'select' : element.tag === 'textarea' || (element.tag === 'input' && !NOT_TEXT.test(element.type));
  if (!fits) return deny('이 도구로 채울 수 있는 입력란이 아닙니다.');
  if (call.tool === 'fill') return hasMaskedValue(call.text) ? deny('가려진 값은 입력할 수 없습니다.') : allow('글자 입력');
  return mentionsConsent(element.label, element.name, call.option) ? approve('동의 또는 약관') : allow('일반 선택');
}

// 키를 보내는 호출(docs/SECURITY.md 5장). 이름이 사설 IP로 풀리는지는 testCall.ts가 연결할 때 검사한다.
function decideTestCall(request: PolicyRequest, call: Extract<ToolCall, { tool: 'test_key' }>): Decision {
  if (hasMaskedValue([call.url, ...Object.values(call.headers ?? {})].join(' '))) return deny('키 자리는 {KEY}로 적어야 합니다.');
  const address = checkAddress(call.url, { testOrigins: request.testOrigins });
  if (!address.ok) return deny(address.reason);
  const url = new URL(call.url);
  if (!request.docHosts?.has(url.host)) return deny('이번 작업에서 연 공식 문서에 없는 호스트입니다.');
  // 문서 페이지에 섞인 악성 주소일 수 있다. 사용자가 고른 발급 사이트와 같은 기관의 주소로만 보낸다.
  if (!request.issueSite?.origins.some((origin) => isSameSite(origin, call.url))) return deny('발급 사이트와 다른 기관의 주소로는 키를 보내지 않습니다.');
  return request.approvedCalls?.has(url.origin) ? allow('이미 승인한 주소') : approve('키를 처음 보내는 주소');
}

export function decide(request: PolicyRequest): Decision {
  const { call, phase, screen } = request;
  if (screen === 'login' || screen === 'captcha' || screen === 'identity') return handoff('사람이 직접 해야 하는 화면입니다.');
  if (!PHASE_TOOLS[phase].includes(call.tool)) return deny('이 단계에서 쓸 수 없는 도구입니다.');
  if (screen === 'payment' && call.tool !== 'request_takeover' && call.tool !== 'finish') return deny('결제 화면은 조작할 수 없습니다.');

  switch (call.tool) {
    case 'open_url':
      return decideOpen(request, call.url);
    case 'click':
      return decideClick(request, call.element);
    case 'fill':
    case 'select':
    case 'set_checked':
      return decideInput(request, call);
    case 'set_goal':
    case 'search_web':
    case 'request_takeover':
    case 'go_retrieve':
    case 'go_apply':
    case 'finish':
    case 'save_key': // 자리표시 검사는 도구가 한다
    case 'screenshot': // 비밀 값이 보이는지는 도구가 찍기 전후로 검사한다
      return allow('화면을 조작하지 않는 도구');
    case 'ask_user': {
      const text = squash(call.question);
      return SECRET_LABEL.test(text) || SECRET_QUESTION.test(text) || SECRET_WORD.test(words(call.question))
        ? deny('비밀번호, 인증번호, 키, 결제 정보는 물을 수 없습니다.')
        : allow('사용자에게 질문');
    }
    case 'test_key':
      return decideTestCall(request, call);
    default:
      // propose_candidates는
      // 도구를 만들 때 각자의 규칙과 테스트를 함께 추가한다. 그 전까지는 막는다.
      return deny('아직 규칙을 정하지 않은 도구입니다.');
  }
}

/** 브라우저 기본 알림창. prompt에 넣을 값은 모델이 아니라 사용자가 쓴다. */
export function decideDialog(type: string): Decision {
  return type === 'alert' ? allow('확인만 하는 알림') : approve('사이트 확인창');
}
