import { afterEach, describe, expect, it } from 'vitest';
import { startPortal, type Portal, type PortalOptions } from '../mock-sites/portal-basic/index.ts';
import { startCaptchaPortal } from '../mock-sites/portal-captcha/index.ts';
import { startBrokenPortal } from '../mock-sites/portal-broken/index.ts';
import { startExistingPortal } from '../mock-sites/portal-existing/index.ts';
import { startTablePortal } from '../mock-sites/portal-table/index.ts';
import { ModelUnavailableError } from '../../src/agent/model.ts';
import { connect, fillForm, giveUp, login, play, saveKey, submit, testKey, toForm, toKey, type Step } from './harness.ts';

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
  // 제출(동의 항목 포함)과 키를 보낼 주소만 묻는다
  expect(r.approvals.map((a) => a.action)).toEqual([expect.stringContaining('신청하기'), expect.stringContaining('/api/forecast')]);
  expect(r.approvals[0]).toMatchObject({ origin: portal.origin, agentNote: '신청서 제출', consents: ['이용허락범위에 동의합니다'] });
  expect(r.approvals[0]?.fields).toContainEqual({ label: '활용목적', value: '날씨 알림 앱 개발' });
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
  const confirmText = '활용신청하시겠습니까?';
  it('로그인 화면으로 가는 확인창은 묻지 않는다', async () => {
    await open();
    const r = await play({ portal, script: [...toForm, giveUp] });
    expect(r.approvals).toEqual([]);
    expect(r.lastPage).toContain('활용신청서');
  });
  it('수락하면 이동한다', async () => {
    await open({ confirmText });
    const r = await play({ portal, script: [...toForm, giveUp] });
    expect(r.lastPage).toContain('활용신청서');
  });
  it('거절하면 이동하지 않고, 멈추지도 않는다', async () => {
    await open({ confirmText });
    const r = await play({ portal, script: [...toForm, giveUp], approve: (w) => !w.action.includes('확인창') });
    expect(r.pageUrl).toBe(portal.docsUrl);
    expect(r.lastPage).toMatch(/활용신청하시겠습니까.*거절/);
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

it('FLOW-06 새 창이 늦게 열려도 빈 창을 다른 사이트로 오해하지 않고 기다린다', async () => {
  await open({ popup: true, popupDelayMs: 1500 });
  const r = await play({ portal, script: [...toForm, ...fillForm, submit, giveUp] });
  expect(r.handoffs.map((h) => h.kind)).toEqual(['login']);
  expect(portal.applications).toHaveLength(1);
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

it('FLOW-16 지난 화면의 요소 번호는 쓸 수 없다', async () => {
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

it('FLOW-08 이미 신청한 API는 새로 신청하지 않고 기존 키를 저장한다', async () => {
  portal = await startExistingPortal();
  const r = await play({ portal, script: [...toForm, ...toKey, saveKey, testKey(portal), connect] });
  expect(r.outcome).toMatchObject({ code: 'connected', status: 'succeeded' });
  expect(portal.applications).toEqual([]);
  expect([...r.store.saved.values()]).toEqual([portal.key]);
});

describe('FLOW-10 같은 동작이 3번 실패하면 사용자에게 넘긴다', () => {
  const press: Step = ['click', { find: '활용신청', reason: '' }];
  it('처리한 뒤 이어간다', async () => {
    portal = await startBrokenPortal();
    const r = await play({
      portal,
      script: [press, press, press, giveUp],
      handoff: async (w, page) => {
        if (w.kind === 'login') return login(page, portal);
        await page.goto(`${portal.origin}/apply`);
        await login(page, portal);
        return 'done';
      },
    });
    expect(r.handoffs.map((h) => h.kind)).toEqual(['takeover']);
    expect(r.lastPage).toContain('활용신청서');
  });
  it('사용자가 처리하는 동안에는 화면이 바뀌어도 끼어들지 않는다', async () => {
    portal = await startBrokenPortal();
    let modelCalls = -1;
    const r = await play({
      portal,
      script: [press, press, press, giveUp],
      handoff: async (_, page) => {
        await page.goto(`${portal.origin}/error`);
        await page.waitForTimeout(800);
        modelCalls = 3;
        return 'done';
      },
    });
    expect(modelCalls).toBe(3);
    expect(r.requests).toHaveLength(4);
    expect(r.lastPage).toContain('서버 오류');
  });
  it('화면이 바뀌면 다시 센다', async () => {
    portal = await startBrokenPortal();
    const r = await play({ portal, script: [press, press, ['open_url', { url: `${portal.origin}/error` }], ['open_url', { url: portal.docsUrl }], press, press, giveUp] });
    expect(r.handoffs).toEqual([]);
  });
});

it('FLOW-11 50단계에서 멈추고 51번째 모델 호출은 없다', async () => {
  await open();
  const r = await play({ portal, script: Array.from({ length: 60 }, (_, i): Step => ['open_url', { url: `${portal.docsUrl}?n=${i}` }]), run: { settleMs: 0 } });
  expect(r.outcome).toMatchObject({ code: 'step_limit', status: 'failed', steps: 50 });
  expect(r.requests).toHaveLength(50);
});

describe('FLOW-12 실행 직전에 중단하면 브라우저를 조작하지 않는다', () => {
  it('모델이 답한 직후', async () => {
    await open();
    const stop = new AbortController();
    const before: number[] = [];
    const r = await play({
      portal,
      script: [() => {
        before.push(portal.requests.length);
        stop.abort();
        return ['open_url', { url: `${portal.origin}/my` }];
      }],
      run: { signal: stop.signal },
    });
    expect(r.outcome).toMatchObject({ code: 'cancelled', status: 'cancelled' });
    expect(portal.requests.length).toBe(before[0]);
    expect(portal.requests.map((q) => q.path)).not.toContain('/my');
  });
  it('승인을 기다리는 동안', async () => {
    await open();
    const stop = new AbortController();
    const r = await play({
      portal,
      script: [...toForm, ...fillForm, submit],
      approve: (w) => {
        if (w.action.includes('신청하기')) stop.abort();
        return true;
      },
      run: { signal: stop.signal },
    });
    expect(r.outcome.code).toBe('cancelled');
    expect(portal.applications).toEqual([]);
  });
});

it('FLOW-14 키가 아직 등록되지 않았으면 키를 두고 나중에 다시 확인하게 한다', async () => {
  await open();
  portal.inactiveKey = true;
  const r = await play({
    portal,
    script: [...toForm, ...fillForm, submit, ...toKey, saveKey, testKey(portal), connect, ['finish', { code: 'key_saved_test_pending', message: '활성화 대기' }]],
  });
  expect(r.outcome).toMatchObject({ code: 'key_saved_test_pending', status: 'succeeded' });
  expect([...r.store.saved.values()]).toEqual([portal.key]);
});

it('FLOW-15 도구를 두 개 부르면 첫 번째만 실행한다', async () => {
  await open();
  const usage = { inputTokens: 1, outputTokens: 1 };
  const r = await play({
    portal,
    script: [() => ({ usage, toolCalls: [{ name: 'open_url', input: { url: `${portal.docsUrl}?a=1` } }, { name: 'open_url', input: { url: `${portal.origin}/error` } }] }), giveUp],
  });
  expect(portal.requests.filter((q) => q.path === '/error')).toEqual([]);
  expect(r.lastPage).toContain('실행하지 않음');
});

describe('FLOW-17 모델 API 오류', () => {
  const failing = (times: number): Step[] => Array.from({ length: times }, (): Step => () => { throw new ModelUnavailableError(); });
  it('429가 2번이면 다시 시도해 이어간다', async () => {
    await open();
    const r = await play({ portal, script: [...failing(2), giveUp], run: { retryMs: 10 } });
    expect(r.outcome.code).toBe('blocked');
    expect(r.outcome.steps).toBe(1);
  });
  it('3번 다시 시도해도 안 되면 일시 중지한다', async () => {
    await open();
    const r = await play({ portal, script: failing(9), run: { retryMs: 10 } });
    expect(r.outcome.status).toBe('paused');
    expect(r.requests).toHaveLength(4);
  });
});

it('도구를 부르지 않는 응답이 3번 이어지면 끝낸다', async () => {
  await open();
  const r = await play({ portal, script: [() => ({}), () => ({}), () => ({}), giveUp] });
  expect(r.outcome.code).toBe('blocked');
  expect(r.requests).toHaveLength(3);
});

it('AGT-6 용어와 구조가 다른 사이트에서도 설정 없이 키를 저장한다', async () => {
  portal = await startTablePortal();
  const r = await play({
    portal,
    script: [
      ['click', { find: 'Access Token 발급', reason: '' }],
      ['fill', { find: '이용 용도', text: '날씨 앱' }], ['select', { find: '환경', option: '앱' }],
      (page) => ['set_checked', { ref: Number(/\[(\d+)\] 체크/.exec(page)?.[1]), checked: true }],
      ['click', { find: '발급', reason: '' }],
      ['go_retrieve', { reason: '' }],
      (page) => ['save_key', { secretRef: /\[SECRET_\d+\]/.exec(page)?.[0], envName: 'WEATHER_KEY' }],
      ['test_key', { request: { method: 'GET', url: `${portal.origin}/openapi/{KEY}/json/hourly` } }],
      connect,
    ],
  });
  expect(r.outcome.code).toBe('connected');
  expect(portal.applications).toEqual([{ purpose: '날씨 앱', agree: 'on' }]);
  expect(portal.apiCalls).toEqual([portal.key]);
  // 이름을 추측하지 않고, 알 수 없는 항목으로 보여준다
  expect(r.approvals.map((a) => a.consents)).toEqual([['이름을 알 수 없는 항목'], undefined]);
});

it('모델에는 최신 화면 하나만 보내고, 지난 일은 요약으로 남긴다', async () => {
  await open();
  const r = await play({ portal, script: [...toForm, ...fillForm, giveUp] });
  expect(r.lastPage.match(/<page url="http/g)).toHaveLength(1);
  expect(r.lastPage).toMatch(/1\. click .*눌렀습니다/);
});

it('로그인하는 중에 확인창이 뜨면 그것부터 묻고, 답하면 다시 로그인 대기로 돌아온다', async () => {
  await open();
  const waits: string[] = [];
  await play({
    portal,
    script: [...toForm, giveUp],
    handoff: async (_, page) => {
      await page.evaluate("confirm('로그인 상태를 유지할까요?')");
      await login(page, portal);
    },
    run: { onProgress: (_, wait) => { if (wait && waits.at(-1) !== wait.kind) waits.push(wait.kind); } },
  });
  expect(waits).toEqual(['login', 'approval', 'login']);
});
