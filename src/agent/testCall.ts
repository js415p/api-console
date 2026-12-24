import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { isPublicIp } from '../browser/address.ts';
import type { TestRequest } from '../shared/types.ts';

// 키를 실제로 보내는 유일한 곳(docs/SECURITY.md 5장). 정책과 승인을 통과한 요청만 받는다.

const MAX_BODY = 64 * 1024;
const FORBIDDEN_HEADERS = /^(host|cookie|connection|content-length|transfer-encoding|upgrade|proxy-.*)$/i;

export interface CallResult { status: number; body: string }
export type TestVerdict = 'ok' | 'pending' | 'failed';

/** 이름 풀이 결과를 검사하고, 검사한 IP로만 연결한다. 검사와 연결 사이에 결과가 바뀌는 것을 막는다. */
const publicOnly = (resolve: typeof dns.lookup): LookupFunction => (hostname, options, callback) => {
  resolve(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '');
    const [first] = addresses;
    if (!first || !addresses.every((a) => isPublicIp(a.address))) return callback(new Error('내부망 주소로 연결할 수 없습니다.'), '');
    if (options.all) return callback(null, addresses);
    callback(null, first.address, first.family);
  });
};

export interface CallOptions { testOrigins?: readonly string[] | undefined; signal?: AbortSignal | undefined; timeoutMs?: number; resolve?: typeof dns.lookup }

export function callOnce(request: TestRequest, key: string, options: CallOptions = {}): Promise<CallResult> {
  const { testOrigins, signal, timeoutMs = 15_000, resolve = dns.lookup } = options;
  const url = new URL(request.url.replace('{KEY}', () => encodeURIComponent(key)));
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers ?? {})) {
    if (FORBIDDEN_HEADERS.test(name)) throw new Error('쓸 수 없는 헤더가 있습니다.');
    headers[name] = value.replace('{KEY}', () => key);
  }
  const lookup = testOrigins?.includes(url.origin) ? undefined : publicOnly(resolve);
  const timeout = AbortSignal.timeout(timeoutMs);

  return new Promise((done, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    // http.request는 리다이렉트를 따라가지 않는다.
    const req = client.request(url, {
      method: 'GET', headers, agent: false, signal: signal ? AbortSignal.any([signal, timeout]) : timeout, ...(lookup ? { lookup } : {}),
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const finish = () => done({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).subarray(0, MAX_BODY).toString('utf8') });
      res.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        size += chunk.length;
        if (size > MAX_BODY) {
          finish();
          res.destroy();
        }
      });
      res.on('end', finish);
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

const NOT_REGISTERED = /SERVICE_KEY_IS_NOT_REGISTERED|not[ _]registered|등록되지 않은|unregistered/i;
const RESULT_CODE = /["<]?\b(?:resultCode|returnReasonCode|errorCode|CODE)["\s]*[:>]\s*"?([\w-]+)/gi;
const SUCCESS_CODE = /^(0+|200|INFO-0+|ok|success|normal)$/i;

/** 모델의 말이 아니라 응답으로 판정한다. 모르는 모양의 2xx 응답은 성공으로 본다. */
export function judge({ status, body }: CallResult): TestVerdict {
  if (NOT_REGISTERED.test(body)) return 'pending';
  if (status < 200 || status >= 300 || !body.trim()) return 'failed';
  return [...body.matchAll(RESULT_CODE)].every((m) => SUCCESS_CODE.test(m[1] ?? '')) ? 'ok' : 'failed';
}
