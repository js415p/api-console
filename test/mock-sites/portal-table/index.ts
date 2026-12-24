import { randomBytes, randomUUID } from 'node:crypto';
import type { Portal } from '../portal-basic/index.ts';
import { redirect, startServer } from '../server.ts';

/** 용어와 구조가 다른 사이트. 표 형식의 신청서, 새 창, 16진수 키, 경로에 키를 넣는 API. */
export async function startTablePortal(): Promise<Portal> {
  const key = `a1${randomBytes(31).toString('hex')}`;
  const user = { id: `user${randomBytes(3).toString('hex')}`, password: `pw!${randomBytes(9).toString('base64url')}` };
  const sid = randomUUID();
  const state = { applications: [] as Portal['applications'], logins: [] as Portal['logins'], apiCalls: [] as string[], extras: [] as string[], paid: 0, inactiveKey: false };
  const page = (title: string, body: string) => ({ body: `<!doctype html><title>${title}</title><table><tr><td><b>${title}</b></td></tr></table>${body}` });

  const server = await startServer(({ method, url, cookies, form }) => {
    const loggedIn = cookies.includes(`token=${sid}`);
    const [, first, sent = ''] = url.pathname.split('/');
    if (first === 'openapi') {
      state.apiCalls.push(sent);
      const ok = sent === key;
      return { type: 'application/json', body: JSON.stringify({ RESULT: { CODE: ok ? 'INFO-000' : 'INFO-100', MESSAGE: ok ? '정상 처리' : '인증키가 유효하지 않습니다' } }) };
    }
    switch (`${method} ${url.pathname}`) {
      case 'GET /catalog/hourly':
        return page('시간별 기상 관측', `<table><tr><th>호출 형식</th><td>${server.origin}/openapi/(토큰)/json/hourly</td></tr><tr><th>요금</th><td>무료</td></tr></table>
          <div role="button" tabindex="0" onclick="window.open('/console/token')" style="cursor:pointer">Access Token 발급</div>`);
      case 'GET /member/signin':
        return page('Sign in', '<form method="post" action="/member/signin"><input name="id"><input type="password" name="pw"><button>Sign in</button></form>');
      case 'POST /member/signin': {
        const ok = form.get('id') === user.id && form.get('pw') === user.password;
        state.logins.push({ ok });
        return ok ? redirect('/console/token', { 'set-cookie': `token=${sid}; Path=/; HttpOnly` }) : redirect('/member/signin');
      }
      case 'GET /console/token':
        if (!loggedIn) return redirect('/member/signin');
        if (state.applications.length) {
          return page('My Tokens', `<table><tr><th>서비스</th><th>Access Token</th><th>상태</th></tr><tr><td>시간별 기상 관측</td><td>${key}</td><td>사용 중</td></tr></table>`);
        }
        return page('Token Request', `<form method="post" action="/console/token"><table>
          <tr><th>이용 용도</th><td><input name="purpose"></td></tr><tr><th>환경</th><td><select name="env"><option>선택하세요</option><option>웹</option><option>앱</option></select></td></tr>
          <tr><th>확인</th><td><input type="checkbox" name="chk1"></td></tr></table><input type="submit" value="발급"></form>`);
      case 'POST /console/token':
        if (!loggedIn) return redirect('/member/signin');
        state.applications.push({ purpose: form.get('purpose') ?? '', agree: form.get('chk1') ?? '' });
        return redirect('/console/token');
      default:
        return { status: 404, body: '없는 페이지' };
    }
  });
  return Object.assign(state, server, { key, user, captchaAnswer: () => '', finishReview: () => {}, docsUrl: `${server.origin}/catalog/hourly` });
}
