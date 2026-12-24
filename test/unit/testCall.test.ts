import type dns from 'node:dns';
import { afterEach, expect, it } from 'vitest';
import { callOnce, judge } from '../../src/agent/testCall.ts';
import { redirect, startServer, type MockServer } from '../mock-sites/server.ts';

const KEY = 'fake+Key/12==';
const servers: MockServer[] = [];
afterEach(() => Promise.all(servers.splice(0).map((s) => s.close())));

it('키를 인코딩해 한 번만 보내고 리다이렉트는 따라가지 않는다', async () => {
  const target = await startServer(() => ({ body: '받음' }));
  const seen: (string | null)[] = [];
  const api = await startServer(({ url }) => {
    seen.push(url.searchParams.get('k'));
    return redirect(`${target.origin}/?k=${encodeURIComponent(KEY)}`);
  });
  servers.push(target, api);
  const result = await callOnce({ method: 'GET', url: `${api.origin}/v1?k={KEY}` }, KEY, { testOrigins: [api.origin] });
  expect(result.status).toBe(302);
  expect(judge(result)).toBe('failed');
  expect(seen).toEqual([KEY]);
  expect(target.requests).toEqual([]);
});

it('이름이 내부망 IP로 풀리면 보내지 않는다', async () => {
  const inside = await startServer(() => ({ body: '받음' }));
  servers.push(inside);
  const port = new URL(inside.origin).port;
  for (const list of [[{ address: '127.0.0.1', family: 4 }], [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }]]) {
    const resolve = ((_h: string, _o: unknown, cb: (e: null, a: typeof list) => void) => cb(null, list)) as unknown as typeof dns.lookup;
    await expect(callOnce({ method: 'GET', url: `http://api.example.kr:${port}/?k={KEY}` }, KEY, { resolve })).rejects.toThrow('내부망');
  }
  expect(inside.requests).toEqual([]);
});

it('시간 제한과 위험한 헤더를 지킨다', async () => {
  const slow = await startServer(() => ({ body: 'x' }));
  servers.push(slow);
  await expect(callOnce({ method: 'GET', url: `${slow.origin}/{KEY}` }, KEY, { testOrigins: [slow.origin], signal: AbortSignal.abort() })).rejects.toThrow();
  expect(() => callOnce({ method: 'GET', url: `${slow.origin}/`, headers: { Host: '{KEY}' } }, KEY)).toThrow();
  expect(slow.requests).toEqual([]);
});

it('응답으로 성공, 활성화 대기, 실패를 구분한다', () => {
  const at = (status: number, body: string) => judge({ status, body });
  expect(at(200, '{"response":{"header":{"resultCode":"00"}}}')).toBe('ok');
  expect(at(200, '<resultCode>0000</resultCode>')).toBe('ok');
  expect(at(200, '{"RESULT":{"CODE":"INFO-000"}}')).toBe('ok');
  expect(at(200, '[1,2]')).toBe('ok');
  expect(at(200, '<returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg><returnReasonCode>30</returnReasonCode>')).toBe('pending');
  expect(at(200, '{"resultCode":"22"}')).toBe('failed');
  expect(at(200, '{"RESULT":{"CODE":"INFO-100"}}')).toBe('failed');
  expect(at(500, '{"resultCode":"00"}')).toBe('failed');
  expect(at(200, ' ')).toBe('failed');
});
