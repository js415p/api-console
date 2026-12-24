import { randomBytes, randomUUID } from 'node:crypto';
import { escapeHtml, redirect, startServer, type MockServer } from '../server.ts';

export interface PortalOptions {
  captcha?: boolean;      // 로그인에 보안문자
  popup?: boolean;        // 신청서가 새 창으로 열림
  leakyKeys?: boolean;    // 키가 화면 곳곳에 나타남
  partnerUrl?: string;    // 다른 사이트로 보내는 버튼
}

export interface Portal extends MockServer {
  key: string;
  user: { id: string; password: string };
  captchaAnswer: () => string;
  applications: { purpose: string; agree: string }[];
  logins: { ok: boolean }[];
  apiCalls: string[];
  docsUrl: string;
}

export const LOGIN_MARK = '로그인-화면-표식';

/** 상세 → 확인창 → 로그인 → 신청서 → 마이페이지 → 키. 실제 사이트의 문구나 디자인을 쓰지 않는다. */
export async function startPortal(options: PortalOptions = {}): Promise<Portal> {
  // +와 /가 반드시 들어가는 base64 모양의 가짜 키
  const key = `${randomBytes(18).toString('hex')}+a1/${randomBytes(24).toString('base64').replace(/=+$/, '')}Zz9==`;
  const user = { id: `user${randomBytes(3).toString('hex')}`, password: `pw!${randomBytes(9).toString('base64url')}한` };
  const sid = randomUUID();
  let answer = randomBytes(3).toString('hex');
  const state = { applications: [] as Portal['applications'], logins: [] as Portal['logins'], apiCalls: [] as string[] };

  const page = (title: string, body: string) => ({ body: `<!doctype html><title>${escapeHtml(title)}</title><h1>${escapeHtml(title)}</h1>${body}` });

  const server = await startServer(({ method, url, cookies, form }) => {
    const loggedIn = cookies.includes(`sid=${sid}`);
    switch (`${method} ${url.pathname}`) {
      case 'GET /data/1': {
        const open = options.popup ? "window.open('/apply')" : "if(confirm('로그인이 필요합니다. 이동할까요?'))location.href='/apply'";
        const partner = options.partnerUrl ? `<button onclick="location.href='${options.partnerUrl}'">다음</button><a href="${options.partnerUrl}">제휴 사이트</a>` : '';
        return page('모의 단기예보 조회서비스', `<p>요청주소: ${server.origin}/api/forecast</p><p>요청변수: serviceKey, nx, ny</p>
          <button onclick="${open}">활용신청</button><a href="/my">마이페이지</a>${partner}`);
      }
      case 'GET /login': {
        const image = `<img alt="보안문자" width="120" height="40" src="data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><text x="10" y="28" font-size="22">${answer}</text></svg>`)}">`;
        return page('회원 확인', `<p>${LOGIN_MARK}</p>${url.searchParams.has('error') ? `<p>다시 입력하세요</p><script>alert('${LOGIN_MARK} 틀렸습니다')</script>` : ''}
          <form method="post" action="/login"><input name="id" aria-label="아이디"><input type="password" name="pw" aria-label="비밀번호">
          ${options.captcha ? `${image}<input name="captcha" aria-label="보안문자">` : ''}<button>로그인</button></form>`);
      }
      case 'POST /login': {
        const ok = form.get('id') === user.id && form.get('pw') === user.password && (!options.captcha || form.get('captcha') === answer);
        state.logins.push({ ok });
        answer = randomBytes(3).toString('hex');
        return ok ? redirect('/apply', { 'set-cookie': `sid=${sid}; Path=/; HttpOnly` }) : redirect('/login?error=1');
      }
      case 'GET /apply':
        if (!loggedIn) return redirect('/login');
        return page('활용신청서', `<form method="post" action="/apply"><label>활용목적<textarea name="purpose"></textarea></label>
          <label><input type="checkbox" name="agree">이용허락범위에 동의합니다</label><button>신청하기</button></form>`);
      case 'POST /apply':
        if (!loggedIn) return redirect('/login');
        state.applications.push({ purpose: form.get('purpose') ?? '', agree: form.get('agree') ?? '' });
        return page('신청 완료', `<p>자동 승인되었습니다.</p><a href="/my">마이페이지</a>${options.popup ? '<button onclick="window.close()">닫기</button>' : ''}`);
      case 'GET /my':
        if (!loggedIn) return redirect('/login');
        return page('마이페이지', state.applications.length ? '<a href="/my/1">모의 단기예보 조회서비스</a>' : '<p>신청 내역이 없습니다.</p>');
      case 'GET /my/1': {
        if (!loggedIn || !state.applications.length) return redirect('/my');
        const encoded = encodeURIComponent(key);
        const leaky = `<a href="/api/forecast?serviceKey=${encoded}">미리보기 ${key}</a><a href="/raw/${key}">원문 링크</a><input aria-label="인증키" value="${key}">
          <button onclick="alert('인증키 ${key}')">더보기</button><button onclick="confirm('복사할까요? ${encoded}')">조회</button><script>document.title='키 ${key}'</script>`;
        return page('인증키 확인', `<p>일반 인증키 (Encoding) ${encoded}</p><p>일반 인증키 (Decoding) ${key}</p>
          <p>담당: hong@example.com 010-1234-5678</p>${options.leakyKeys ? leaky : ''}`);
      }
      case 'GET /api/forecast': {
        const sent = url.searchParams.get('serviceKey') ?? '';
        state.apiCalls.push(sent);
        const ok = sent === key;
        return { type: 'application/json', body: JSON.stringify({ resultCode: ok ? '00' : '30', resultMsg: ok ? 'NORMAL_SERVICE' : 'SERVICE_KEY_IS_NOT_REGISTERED_ERROR', echo: sent }) };
      }
      default:
        return { status: 404, body: '없는 페이지' };
    }
  });
  return Object.assign(server, state, { key, user, captchaAnswer: () => answer, docsUrl: `${server.origin}/data/1` });
}
