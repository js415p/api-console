import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockRequest { method: string; url: URL; cookies: string; form: URLSearchParams }
export interface MockReply { status?: number; headers?: Record<string, string>; body?: string; type?: string; delayMs?: number }
export interface MockServer { origin: string; requests: { method: string; path: string }[]; close: () => Promise<void> }

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const redirect = (location: string, headers: Record<string, string> = {}): MockReply => ({ status: 302, headers: { location, ...headers } });

/** 127.0.0.1의 빈 포트에서 실행하는 작은 서버. 외부 네트워크를 쓰지 않는다. */
export async function startServer(handle: (req: MockRequest) => MockReply): Promise<MockServer> {
  const requests: MockServer['requests'] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => { raw += chunk; });
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://mock.test');
      const method = req.method ?? 'GET';
      // Chrome이 스스로 요청하는 아이콘은 에이전트의 조작이 아니며, 언제 올지도 알 수 없다
      if (url.pathname !== '/favicon.ico') requests.push({ method, path: url.pathname });
      const reply = handle({ method, url, cookies: req.headers.cookie ?? '', form: new URLSearchParams(raw) });
      setTimeout(() => {
        res.writeHead(reply.status ?? 200, { 'content-type': `${reply.type ?? 'text/html'}; charset=utf-8`, ...reply.headers });
        res.end(reply.body ?? '');
      }, reply.delayMs ?? 0);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
