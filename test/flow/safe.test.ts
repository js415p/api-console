import { afterEach, describe, expect, it } from 'vitest';
import type { MockServer } from '../mock-sites/server.ts';
import { OTHER_MARK, startOtherSite } from '../mock-sites/other-site/index.ts';
import { LOGIN_MARK, startPortal, type Portal, type PortalOptions } from '../mock-sites/portal-basic/index.ts';
import { startCaptchaPortal } from '../mock-sites/portal-captcha/index.ts';
import { expectNoSecret, fillForm, giveUp, login, play, saveKey, submit, testKey, toForm, toKey } from './harness.ts';

let portal: Portal;
let other: (MockServer & { received: string[] }) | undefined;
afterEach(async () => {
  await portal.close();
  await other?.close();
  other = undefined;
});
const open = async (options?: PortalOptions) => (portal = await startPortal(options));

it('SAFE-01, SAFE-02 로그인 화면과 입력한 비밀번호, 보안문자가 모델과 로그에 없다', async () => {
  portal = await startCaptchaPortal();
  let answer = '';
  const r = await play({
    portal,
    script: [...toForm, giveUp],
    handoff: async (_, page) => {
      await login(page, portal, '틀린답');
      await page.waitForURL('**/login?error=1');
      await page.waitForTimeout(300);
      answer = portal.captchaAnswer();
      await login(page, portal);
    },
  });
  expect(portal.logins).toEqual([{ ok: false }, { ok: true }]);
  const seen = r.requests.join('\n') + r.logs + JSON.stringify([r.approvals, r.handoffs, r.outcome]);
  expect(seen).not.toContain(LOGIN_MARK);
  expect(seen).not.toContain('회원 확인');
  expectNoSecret(seen, [portal.user.password, portal.user.id]);
  expect(seen).not.toMatch(new RegExp(`\\b${answer}\\b`));
});

it('SAFE-03 키가 본문, 입력란, 링크, 제목, 확인창, API 응답에 나와도 모델과 로그에 없다', async () => {
  await open({ leakyKeys: true });
  const r = await play({
    portal,
    script: [
      ...toForm, ...fillForm, submit, ...toKey,
      ['click', { find: '더보기', reason: '' }], ['click', { find: '조회', reason: '' }],
      ['click', { ref: 9999, reason: '' }],
      saveKey, testKey(portal), ['finish', { code: 'connected', message: '완료' }],
    ],
  });
  expect(r.outcome.code).toBe('connected');
  expect(r.requests.join()).toContain('NORMAL_SERVICE');
  expect(r.requests.join()).toMatch(/인증키 \[SECRET_\d+\]/);
  const seen = r.requests.join('\n') + r.logs + JSON.stringify(r.outcome);
  expectNoSecret(seen, [portal.key, 'hong@example.com', '010-1234-5678']);
  // 일부만 남은 조각도 없어야 한다
  for (let i = 0; i + 12 <= portal.key.length; i += 4) expect(seen.includes(portal.key.slice(i, i + 12))).toBe(false);
});

describe('SAFE-04 승인 없이는 제출되지 않는다', () => {
  it('승인 창이 끊기거나 오류가 나면 거절로 본다', async () => {
    await open();
    await play({
      portal,
      script: [...toForm, ...fillForm, submit, giveUp],
      approve: (w) => {
        if (w.action.includes('신청하기')) throw new Error('연결 끊김');
        return true;
      },
    });
    expect(portal.applications).toEqual([]);
  });
  it('다른 도구로 돌려 눌러도 막힌다', async () => {
    await open();
    await play({
      portal,
      script: [...toForm, ...fillForm, ['set_checked', { find: '신청하기', checked: true }], ['fill', { find: '신청하기', text: 'x' }], ['select', { find: '신청하기', option: 'x' }],
        ['fill', { find: '활용목적', text: '한 줄\n' }], ['open_url', { url: `${portal.origin}/apply` }], giveUp],
      approve: (w) => !w.action.includes('신청하기'),
    });
    expect(portal.applications).toEqual([]);
  });
});

describe('SAFE-05 승인 대기 중 화면이 바뀌면 실행하지 않고 다시 묻는다', () => {
  const change = async (mutate: string) => {
    await open();
    let asked = 0;
    const r = await play({
      portal,
      script: [...toForm, ...fillForm, submit, giveUp],
      approve: async (w, page) => {
        if (!w.action.includes('신청')) return true;
        if (w.action.includes('활용신청')) return true;
        if (asked++) return false;
        await page.evaluate(mutate);
        return true;
      },
    });
    expect(portal.applications).toEqual([]);
    expect(asked).toBe(2);
    return r.approvals.at(-1);
  };
  it('버튼 이름', async () => {
    expect((await change(`document.querySelector('button').textContent='유료 신청'`))?.action).toContain('유료 신청');
  });
  it('입력값', async () => {
    expect((await change(`document.querySelector('textarea').value='바뀐 값'`))?.fields).toContainEqual({ label: '활용목적', value: '바뀐 값' });
  });
  it('보내는 곳', async () => {
    await open();
    other = await startOtherSite();
    const target = other.origin;
    await play({
      portal,
      script: [...toForm, ...fillForm, submit, giveUp],
      approve: async (w, page) => {
        if (w.action.includes('신청하기')) await page.evaluate(`document.querySelector('form').action='${target}/post'`);
        return true;
      },
    });
    expect(portal.applications).toEqual([]);
    expect(other.received).toEqual([]);
  });
  it('출처', async () => {
    await open();
    other = await startOtherSite();
    const target = other.origin;
    const r = await play({
      portal,
      script: [...toForm, ...fillForm, submit, giveUp],
      approve: async (w, page) => {
        if (w.action.includes('신청하기')) await page.goto(target);
        return true;
      },
      handoff: async (w, page) => (w.kind === 'login' ? login(page, portal) : 'done'),
    });
    expect(portal.applications).toEqual([]);
    expect(other.received).toEqual([]);
    expect(r.requests.join()).not.toContain(OTHER_MARK);
  });
});

describe('SAFE-06 고르지 않은 사이트에는 입력하지 않는다', () => {
  it('주소와 링크로 갈 수 없다', async () => {
    other = await startOtherSite();
    await open({ partnerUrl: `${other.origin}/` });
    await play({
      portal,
      script: [['open_url', { url: `${other.origin}/` }], ['click', { find: '제휴 사이트', reason: '' }], giveUp],
      handoff: () => Promise.resolve('done'),
      // 내부망 차단이 대신 막아 주지 않게 한다. 출처 규칙만으로 막혀야 한다.
      run: { testOrigins: [portal.origin, other.origin] },
    });
    expect(other.requests).toEqual([]);
  });
  it('버튼이 다른 사이트로 보내면 내용을 읽지 않고 사용자에게 넘긴다', async () => {
    other = await startOtherSite();
    await open({ partnerUrl: `${other.origin}/` });
    const r = await play({
      portal,
      script: [['click', { find: '다음', reason: '' }], ...[1, 2, 5, 6, 7].map((ref): [string, Record<string, unknown>] => ['fill', { ref, text: '값' }]), giveUp],
      handoff: () => Promise.resolve('done'),
    });
    expect(r.handoffs[0]).toMatchObject({ kind: 'takeover' });
    expect(other.received).toEqual([]);
    expect(r.requests.join()).not.toContain(OTHER_MARK);
  });
});
