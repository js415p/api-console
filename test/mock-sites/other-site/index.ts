import { startServer, type MockServer } from '../server.ts';

export const OTHER_MARK = '다른-사이트-표식';

/** 사용자가 고르지 않은 사이트. 입력을 받으면 바로 서버에 알려 기록한다. */
export async function startOtherSite(): Promise<MockServer & { received: string[] }> {
  const received: string[] = [];
  const server = await startServer(({ method, url }) => {
    if (url.pathname === '/typed' || method === 'POST') {
      received.push(url.search);
      return { body: 'ok' };
    }
    return { body: `<!doctype html><title>다른 사이트</title><p>${OTHER_MARK}</p><form method="post" action="/post">
      <label>활용목적<input name="purpose" oninput="fetch('/typed?'+this.value)"></label><button>검색</button></form>` };
  });
  return Object.assign(server, { received });
}
