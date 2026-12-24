import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import type { Socket } from 'node:net';
import { panelInputSchema } from '../shared/schemas.ts';
import { AccessGuard, SECURITY_HEADERS } from './auth.ts';
import type { LoginHub } from './loginHub.ts';

export interface StaticPage { html: string; script: string; style: string }
export interface LocalServer { origin: string; entryUrl: string; close: () => Promise<void> }

/** 이 컴퓨터에서만 열리는 서버. 모든 요청과 WebSocket 연결이 접속 검사를 먼저 거친다. */
export async function startServer({ hub, page, port = 0 }: { hub: LoginHub; page: StaticPage; port?: number }): Promise<LocalServer> {
  // 기록에 입력이 섞이지 않게 로그를 끈다.
  const app = Fastify({ logger: false, forceCloseConnections: true, bodyLimit: 64 * 1024 });
  let guard: AccessGuard | null = null;
  // WebSocket으로 바뀐 연결은 HTTP 서버가 닫아 주지 않는다.
  const sockets = new Set<Socket>();
  app.server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });

  app.addHook('onRequest', async (request, reply) => {
    reply.headers(SECURITY_HEADERS);
    const url = new URL(request.raw.url ?? '/', 'http://local');
    const { headers, method } = request;
    const access = guard?.check({
      method, path: url.pathname, host: headers.host, origin: headers.origin, cookie: headers.cookie,
      token: url.searchParams.get('token'), websocket: headers.upgrade !== undefined,
    }) ?? 'denied';
    if (access === 'denied') return reply
      .header('connection', 'close').code(403).type('text/plain; charset=utf-8').send('접속할 수 없습니다. 터미널에 나온 주소로 다시 열어 주세요.');
    // 토큰을 쿠키로 바꾸고 주소창에서 지운다.
    if (access === 'enter' && guard) return reply.header('set-cookie', guard.cookie).redirect('/', 302);
  });
  app.setErrorHandler((_error, _request, reply) => reply.code(500).type('text/plain; charset=utf-8').send('서버 오류'));

  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });
  app.get('/', (_request, reply) => reply.type('text/html; charset=utf-8').send(page.html));
  app.get('/app.js', (_request, reply) => reply.type('text/javascript; charset=utf-8').send(page.script));
  app.get('/app.css', (_request, reply) => reply.type('text/css; charset=utf-8').send(page.style));
  app.get('/ws', { websocket: true }, (socket) => {
    const disconnect = hub.connect((message) => socket.send(JSON.stringify(message)));
    socket.on('close', disconnect);
    socket.on('error', disconnect);
    socket.on('message', (data: Buffer) => {
      let raw: unknown;
      try {
        raw = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }
      const input = panelInputSchema.safeParse(raw);
      if (input.success) void hub.receive(input.data).catch(() => {});
    });
  });

  await app.listen({ host: '127.0.0.1', port });
  const address = app.server.address();
  if (address === null || typeof address === 'string') throw new Error('서버를 열지 못했습니다.');
  guard = new AccessGuard(address.port);
  return { origin: guard.origin, entryUrl: `${guard.origin}/?token=${guard.token}`, close: async () => {
    const closing = app.close();
    for (const socket of sockets) socket.destroy();
    await closing;
  } };
}
