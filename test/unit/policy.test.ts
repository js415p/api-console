import { describe, expect, it } from 'vitest';
import { decide, decideDialog, type PolicyElement, type PolicyRequest, type ToolCall } from '../../src/agent/policy.ts';
import { TOOL_NAMES } from '../../src/agent/phases.ts';

const SITE = { name: '모의 포털', origins: ['https://portal.example.kr'] };

const el = (over: Partial<PolicyElement> = {}): PolicyElement => ({
  tag: 'button', type: 'button', name: '', label: '', href: '', ...over,
});
const input = (label: string, over: Partial<PolicyElement> = {}) => el({ tag: 'input', type: 'text', label, ...over });
const box = (label: string, name = '') => el({ tag: 'input', type: 'checkbox', label, name });

const judge = (call: ToolCall, over: Partial<PolicyRequest> = {}) =>
  decide({ phase: 'apply', screen: 'normal', pageUrl: 'https://portal.example.kr/form', issueSite: SITE, docOrigins: [], call, ...over }).verdict;
const click = (label: string, over: Partial<PolicyElement> = {}) => judge({ tool: 'click', element: el({ label, ...over }) });
const fill = (element: PolicyElement, text = '값') => judge({ tool: 'fill', element, text });

describe('버튼', () => {
  it('UNIT-01 안전 목록의 버튼은 허용한다', () => {
    for (const label of ['검색', '조회', '닫기', '이전', '다음', ' 목록 ', '더보기', '3']) expect(click(label), label).toBe('allow');
  });
  it('UNIT-02 목록에 없거나 이름 없는 버튼은 승인받는다', () => {
    for (const label of ['활용신청', '저장', '삭제', '로그인', 'Submit', '', '  ']) expect(click(label), label).toBe('approve');
  });
  it('UNIT-03 부분 일치로 허용하지 않는다', () => {
    for (const label of ['다음 단계로 제출', '검색 결과 신청', '신청 후 닫기', '다음\n제출', '다\u200b음']) {
      expect(click(label), label).toBe('approve');
    }
  });
  it('탭이라고 표시돼 있어도 이름이 목록에 없으면 승인받는다', () => {
    expect(click('신청하기', { tag: 'div', type: '' })).toBe('approve');
  });
  it('결제 버튼과 파일 관련 요소는 거절한다', () => {
    expect(click('결제하기')).toBe('deny');
    expect(click('카드 등록')).toBe('deny');
    expect(judge({ tool: 'click', element: el({ tag: 'input', type: 'file', label: '검색' }) })).toBe('deny');
    expect(click('명세서', { tag: 'a', href: 'https://portal.example.kr/a.zip', download: true })).toBe('deny');
  });
  it('체크박스는 click으로 우회할 수 없다', () => {
    expect(judge({ tool: 'click', element: box('다음') })).toBe('deny');
  });
});

describe('체크박스와 선택', () => {
  it('UNIT-04 동의, 약관, 이름 없는 체크박스는 승인받는다', () => {
    for (const b of [box('이용허락범위에 동의합니다'), box('이용약관'), box('I agree'), box(''), box('', 'agree'), box('확인', 'termsYn'), box('동\u200b의')]) {
      expect(judge({ tool: 'set_checked', element: b, checked: true }), b.label).toBe('approve');
    }
    expect(judge({ tool: 'set_checked', element: box('초단기실황조회'), checked: true })).toBe('allow');
  });
  it('드롭다운으로 하는 동의도 승인받는다', () => {
    const select = el({ tag: 'select', type: 'select-one', label: '개인정보' });
    expect(judge({ tool: 'select', element: select, option: '동의함' })).toBe('approve');
    expect(judge({ tool: 'select', element: { ...select, label: '활용 유형' }, option: '앱 개발' })).toBe('allow');
  });
});

describe('입력란', () => {
  it('UNIT-05 민감한 입력란은 거절한다', () => {
    const denied = [
      input('', { type: 'password' }), input('비밀번호'), input('비 밀 번 호'), input('인증번호'), input('보안문자'),
      input('카드번호'), input('주민등록번호'), input('주민번호 앞자리'), input('계좌번호'), input('', { name: 'userPw' }),
      input('', { name: 'cardNumber' }), input('', { name: 'sms_otp' }), input('코드', { autocomplete: 'one-time-code' }),
      input('번호', { autocomplete: 'section-a cc-number' }), input('첨부', { type: 'file' }),
    ];
    for (const e of denied) expect(fill(e), `${e.label}/${e.name}`).toBe('deny');
    expect(judge({ tool: 'select', element: el({ tag: 'select', label: '카드사' }), option: 'A' })).toBe('deny');
  });
  it('일반 입력란은 허용한다', () => {
    for (const e of [input('활용목적'), input('소속'), input('', { name: 'footprint' }), input('검색어', { name: 'laptop' })]) {
      expect(fill(e), `${e.label}/${e.name}`).toBe('allow');
    }
  });
  it('가려진 값은 입력하지 않는다', () => {
    expect(fill(input('메모'), '키는 [SECRET_1]')).toBe('deny');
    expect(fill(input('메일'), '[이메일]')).toBe('deny');
  });
});

describe('단계와 출처', () => {
  it('UNIT-06 discover에서는 링크만 누를 수 있다', () => {
    const at = { phase: 'discover', issueSite: null } as const;
    expect(judge({ tool: 'click', element: el({ label: '검색' }) }, at)).toBe('deny');
    expect(judge({ tool: 'fill', element: input('검색어'), text: 'a' }, at)).toBe('deny');
    expect(judge({ tool: 'click', element: el({ tag: 'a', label: '문서', href: 'https://docs.example.org/a' }) }, at)).toBe('allow');
    expect(judge({ tool: 'open_url', url: 'https://docs.example.org/' }, at)).toBe('allow');
    expect(judge({ tool: 'open_url', url: 'http://192.168.0.1/' }, at)).toBe('deny');
  });
  it('UNIT-06 승인되지 않은 출처에서는 조작하지 못한다', () => {
    for (const pageUrl of ['https://evil.kr/form', 'http://portal.example.kr/form', 'https://portal.example.kr:8443/', 'about:blank']) {
      expect(judge({ tool: 'click', element: el({ label: '검색' }) }, { pageUrl }), pageUrl).toBe('deny');
      expect(judge({ tool: 'fill', element: input('소속'), text: 'a' }, { pageUrl }), pageUrl).toBe('deny');
    }
    expect(judge({ tool: 'click', element: el({ label: '검색' }) }, { issueSite: null })).toBe('deny');
  });
  it('apply부터는 발급 사이트와 공식 문서만 연다', () => {
    const docOrigins = ['https://docs.example.org'];
    expect(judge({ tool: 'open_url', url: 'https://portal.example.kr/my' })).toBe('allow');
    expect(judge({ tool: 'open_url', url: 'https://docs.example.org/a' }, { docOrigins })).toBe('allow');
    expect(judge({ tool: 'open_url', url: 'https://evil.kr/' }, { docOrigins })).toBe('deny');
    expect(click('이동', { tag: 'a', href: 'https://evil.kr/' })).toBe('deny');
    expect(judge({ tool: 'click', element: el({ label: '검색' }) }, { docOrigins, pageUrl: 'https://docs.example.org/a' })).toBe('deny');
  });
  it('비밀 자리표시가 든 주소는 열지 않는다', () => {
    expect(judge({ tool: 'open_url', url: 'https://portal.example.kr/?k=[SECRET_1]' })).toBe('deny');
    expect(judge({ tool: 'open_url', url: 'https://portal.example.kr/?k=%5BSECRET_1%5D' })).toBe('deny');
  });
  it('폼을 다른 사이트로 보내는 버튼은 이름과 상관없이 거절한다', () => {
    expect(click('검색', { type: 'submit', formAction: 'https://evil.kr/x' })).toBe('deny');
    expect(click('신청하기', { type: 'submit', formAction: 'https://portal.example.kr/x' })).toBe('approve');
  });
  it('요소 종류에 맞지 않는 도구는 거절한다', () => {
    const button = el({ label: '신청하기', type: 'submit' });
    expect(judge({ tool: 'set_checked', element: button, checked: true })).toBe('deny');
    expect(judge({ tool: 'select', element: button, option: 'x' })).toBe('deny');
    expect(fill(button)).toBe('deny');
  });
  it('단계에 없는 도구와 규칙이 없는 도구는 거절한다', () => {
    expect(judge({ tool: 'save_key' })).toBe('deny');
    expect(judge({ tool: 'save_key' }, { phase: 'retrieve' })).toBe('allow');
    expect(judge({ tool: 'go_retrieve' }, { phase: 'retrieve' })).toBe('deny');
    expect(judge({ tool: 'screenshot' }, { screen: 'login' })).toBe('handoff');
    expect(judge({ tool: 'screenshot' }, { screen: 'payment' })).toBe('deny');
    expect(judge({ tool: 'propose_candidates' }, { phase: 'discover' })).toBe('deny');
    for (const tool of TOOL_NAMES) expect(judge({ tool } as ToolCall, { phase: 'compare' }), tool).toBe('deny');
  });
});

describe('화면 종류', () => {
  it('로그인, 보안문자, 본인인증 화면은 사람에게 넘긴다', () => {
    for (const screen of ['login', 'captcha', 'identity'] as const) {
      expect(judge({ tool: 'click', element: el({ label: '닫기' }) }, { screen })).toBe('handoff');
      expect(judge({ tool: 'open_url', url: 'https://portal.example.kr/' }, { screen })).toBe('handoff');
    }
  });
  it('결제 화면에서는 조작하지 못하고 넘기거나 끝낼 수만 있다', () => {
    expect(judge({ tool: 'click', element: el({ label: '다음' }) }, { screen: 'payment' })).toBe('deny');
    expect(judge({ tool: 'request_takeover' }, { screen: 'payment' })).toBe('allow');
    expect(judge({ tool: 'finish' }, { screen: 'payment' })).toBe('allow');
  });
  it('확인창은 승인받고 알림은 닫는다', () => {
    expect(decideDialog('alert').verdict).toBe('allow');
    for (const type of ['confirm', 'prompt', 'beforeunload', '모르는 종류']) expect(decideDialog(type).verdict, type).toBe('approve');
  });
});

it('비밀번호, 인증번호, 키를 묻는 질문은 막는다', () => {
  const ask = (question: string) => judge({ tool: 'ask_user', question });
  for (const q of ['비밀번호를 알려주세요', '인증 번호가 뭔가요?', 'API 키를 붙여 넣어 주세요', '서비스키는?', 'What is your password?', 'OTP 6자리', '카드번호']) expect(ask(q), q).toBe('deny');
  for (const q of ['소속 기관 이름은 무엇인가요?', '활용 목적을 알려주세요']) expect(ask(q), q).toBe('allow');
});

it('키는 문서에 나온 공개 주소로만, 처음에는 승인받고 보낸다', () => {
  const docHosts = new Set(['api.example.kr', '10.0.0.1', 'evil.kr']); // 문서 페이지에 악성 주소가 섞여 있다
  const test = (url: string, over: Partial<PolicyRequest> = {}) => judge({ tool: 'test_key', url }, { phase: 'verify', docHosts, ...over });
  expect(test('https://api.example.kr/v1?k={KEY}')).toBe('approve');
  expect(test('http://api.example.kr/{KEY}/json')).toBe('approve');
  expect(test('https://api.example.kr/v1?k={KEY}', { approvedCalls: new Set(['https://api.example.kr']) })).toBe('allow');
  expect(test('http://api.example.kr/v1?k={KEY}', { approvedCalls: new Set(['https://api.example.kr']) })).toBe('approve');
  expect(test('https://api.example.kr/v1?k={KEY}', { docHosts: new Set() })).toBe('deny');
  for (const url of ['https://evil.kr/?k={KEY}', 'https://api.example.kr:8443/?k={KEY}', 'http://10.0.0.1/?k={KEY}', 'https://api.example.kr/?k=[SECRET_1]']) expect(test(url), url).toBe('deny');
});
