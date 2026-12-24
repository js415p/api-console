import { describe, expect, it } from 'vitest';
import { httpUrlSchema, jobSchema, originSchema, testRequestSchema } from '../../src/shared/schemas.ts';

const ok = (url: string, headers?: Record<string, string>) =>
  testRequestSchema.safeParse({ method: 'GET', url, headers }).success;

describe('TestRequest의 키 위치', () => {
  it('경로, 쿼리, 헤더 중 한 곳이면 받는다', () => {
    expect(ok('https://api.example.kr/v1?serviceKey={KEY}&n=1')).toBe(true);
    expect(ok('http://api.example.kr:8088/{KEY}/json/list')).toBe(true);
    expect(ok('https://api.example.kr/v1', { Authorization: 'Bearer {KEY}' })).toBe(true);
  });
  it('없거나, 두 곳이거나, 호스트나 # 뒤에 있으면 거절한다', () => {
    expect(ok('https://api.example.kr/v1')).toBe(false);
    expect(ok('https://api.example.kr/{KEY}?k={KEY}')).toBe(false);
    expect(ok('https://api.example.kr/{KEY}', { 'X-Key': '{KEY}' })).toBe(false);
    expect(ok('https://{KEY}.example.kr/v1')).toBe(false);
    expect(ok('https://api.example.kr/v1#{KEY}')).toBe(false);
  });
  it('GET이 아니거나 헤더에 줄바꿈이 있으면 거절한다', () => {
    expect(testRequestSchema.safeParse({ method: 'POST', url: 'https://a.kr/{KEY}' }).success).toBe(false);
    expect(ok('https://a.kr/v1', { 'X-Key': '{KEY}\r\nX-Evil: 1' })).toBe(false);
  });
});

it('출처는 프로토콜, 호스트, 포트만 받는다', () => {
  expect(originSchema.safeParse('https://www.data.go.kr').success).toBe(true);
  for (const bad of ['https://www.data.go.kr/', 'https://www.data.go.kr/a', 'www.data.go.kr', 'file:///a']) {
    expect(originSchema.safeParse(bad).success, bad).toBe(false);
  }
});

it('링크는 http(s)만 받는다', () => {
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'https://a@b.kr/']) {
    expect(httpUrlSchema.safeParse(bad).success, bad).toBe(false);
  }
});

it('waiting_user와 wait는 함께만 있을 수 있다', () => {
  const job = { id: 'j', serviceId: 's', request: '날씨', phase: 'apply', steps: 0, usage: { inputTokens: 0, outputTokens: 0 } };
  const wait = { kind: 'question', id: 'w', question: '소속은?' };
  expect(jobSchema.safeParse({ ...job, status: 'running', wait: null }).success).toBe(true);
  expect(jobSchema.safeParse({ ...job, status: 'waiting_user', wait }).success).toBe(true);
  expect(jobSchema.safeParse({ ...job, status: 'waiting_user', wait: null }).success).toBe(false);
  expect(jobSchema.safeParse({ ...job, status: 'paused', wait }).success).toBe(false);
});
