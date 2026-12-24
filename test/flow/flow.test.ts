import { afterEach, describe, expect, it } from 'vitest';
import { startPortal, type Portal, type PortalOptions } from '../mock-sites/portal-basic/index.ts';
import { startCaptchaPortal } from '../mock-sites/portal-captcha/index.ts';
import { fillForm, giveUp, login, play, saveKey, submit, testKey, toForm, toKey } from './harness.ts';

let portal: Portal;
afterEach(() => portal.close());
const open = async (options?: PortalOptions) => (portal = await startPortal(options));

it('FLOW-01, FLOW-02 신청부터 테스트 호출까지 하고, 로그인 완료를 스스로 알아차린다', async () => {
  await open();
  const r = await play({
    portal,
    script: [...toForm, ...fillForm, submit, ...toKey, saveKey, testKey(portal), ['finish', { code: 'connected', message: '완료' }]],
  });
  expect(r.outcome.code).toBe('connected');
  expect(portal.applications).toEqual([{ purpose: '날씨 알림 앱 개발', agree: 'on' }]);
  expect([...r.store.saved.values()]).toEqual([portal.key]);
  expect([...r.store.saved.keys()]).toEqual([r.outcome.keyRef]);
  expect(portal.apiCalls).toEqual([portal.key]);
  expect(r.handoffs.map((h) => h.kind)).toEqual(['login']);
  // 활용신청, 사이트 확인창, 동의, 제출, 키를 보낼 주소
  expect(r.approvals.map((a) => a.action)).toEqual([
    expect.stringContaining('활용신청'), expect.stringContaining('로그인이 필요합니다'), expect.stringContaining('동의'),
    expect.stringContaining('신청하기'), expect.stringContaining('/api/forecast'),
  ]);
  expect(r.approvals[3]).toMatchObject({ origin: portal.origin, agentNote: '신청서 제출' });
  expect(r.approvals[3]?.fields).toContainEqual({ label: '활용목적', value: '날씨 알림 앱 개발' });
  expect(r.outcome.steps).toBe(r.requests.length);
  expect(r.outcome.usage.inputTokens).toBe(10 * r.requests.length);
});

it('테스트 호출이 성공하기 전에는 connected로 끝낼 수 없다', async () => {
  await open();
  const r = await play({
    portal,
    script: [...toForm, ...fillForm, submit, ...toKey, saveKey, ['finish', { code: 'connected', message: '완료' }], ['finish', { code: 'key_saved_test_pending', message: '나중에' }]],
  });
  expect(r.outcome.code).toBe('key_saved_test_pending');
});

it('FLOW-03 보안문자를 틀린 동안 기다리고, 맞으면 이어간다', async () => {
  portal = await startCaptchaPortal();
  const r = await play({
    portal,
    script: [...toForm, giveUp],
    handoff: async (_, page) => {
      await login(page, portal, '틀린답');
      await page.waitForURL('**/login?error=1');
      await page.waitForTimeout(600);
      await login(page, portal);
    },
  });
  expect(portal.logins).toEqual([{ ok: false }, { ok: true }]);
  expect(r.handoffs).toHaveLength(1);
  expect(r.lastPage).toContain('활용신청서');
});

it('FLOW-04 제출을 거절하면 신청되지 않는다', async () => {
  await open();
  const r = await play({ portal, script: [...toForm, ...fillForm, submit, giveUp], approve: (w) => !w.action.includes('신청하기') });
  expect(portal.applications).toEqual([]);
  expect(r.lastPage).toContain('거절');
});

describe('FLOW-05 사이트 확인창', () => {
  it('수락하면 이동한다', async () => {
    await open();
    const r = await play({ portal, script: [...toForm, giveUp] });
    expect(r.lastPage).toContain('활용신청서');
  });
  it('거절하면 이동하지 않고, 멈추지도 않는다', async () => {
    await open();
    const r = await play({ portal, script: [...toForm, giveUp], approve: (w) => !w.action.includes('확인창') });
    expect(r.pageUrl).toBe(portal.docsUrl);
    expect(r.lastPage).toMatch(/로그인이 필요합니다.*거절/);
    expect(r.handoffs).toEqual([]);
  });
});

it('FLOW-06 새 창이 열리면 그 창에서, 닫히면 원래 창에서 이어간다', async () => {
  await open({ popup: true });
  const r = await play({
    portal,
    script: [...toForm, ...fillForm, submit, ['click', { find: '닫기', reason: '창 닫기' }], giveUp],
  });
  expect(portal.applications).toHaveLength(1);
  expect(r.pageUrl).toBe(portal.docsUrl);
  expect(r.lastPage).toContain('모의 단기예보 조회서비스');
});

it('FLOW-07 키가 원문과 인코딩본으로 보여도 원문 하나만 저장한다', async () => {
  await open();
  let shown = '';
  const r = await play({
    portal,
    script: [...toForm, ...fillForm, submit, ...toKey, (page) => {
      shown = page;
      const encoded = /\(Encoding\) (\[SECRET_\d+\])/.exec(page)?.[1];
      return ['save_key', { secretRef: encoded, envName: 'WEATHER_KEY' }];
    }, ['finish', { code: 'key_saved_test_pending', message: '' }]],
  });
  expect(new Set(shown.match(/\[SECRET_\d+\]/g))).toHaveProperty('size', 1);
  expect([...r.store.saved.values()]).toEqual([portal.key]);
});

it('지난 화면의 요소 번호는 쓸 수 없다', async () => {
  await open();
  const r = await play({
    portal,
    script: [['click', { find: '마이페이지', reason: '' }], ['fill', { ref: 1, text: 'x' }], giveUp],
  });
  expect(r.lastPage).toContain('최신 화면에 없습니다');
});

it('시작 전에 중단하면 모델도 브라우저도 움직이지 않는다', async () => {
  await open();
  const r = await play({ portal, script: [giveUp], run: { signal: AbortSignal.abort() } });
  expect(r.outcome.code).toBe('cancelled');
  expect(r.requests).toEqual([]);
  expect(portal.requests).toEqual([]);
});
