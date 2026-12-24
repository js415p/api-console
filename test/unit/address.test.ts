import { describe, expect, it } from 'vitest';
import { checkAddress, isApprovedOrigin, isPublicIp, isSameSite } from '../../src/browser/address.ts';

describe('UNIT-12 승인된 출처', () => {
  const origins = ['https://good.kr'];
  it('프로토콜, 호스트, 포트가 모두 같아야 한다', () => {
    for (const url of ['https://good.kr/', 'https://GOOD.kr:443/a?b#c']) expect(isApprovedOrigin(url, origins), url).toBe(true);
    for (const url of [
      'https://good.kr@evil.kr/', 'https://good.kr.evil.kr/', 'https://evilgood.kr/', 'https://www.good.kr/', 'https://good.kr:8443/',
      'http://good.kr/', 'https://user@good.kr/', 'https://gооd.kr/' /* 키릴 문자 о */, 'https://evil.kr/?https://good.kr',
      'https://evil.kr\\@good.kr/', 'blob:https://good.kr/1', 'javascript:alert(1)', '', 'good.kr',
    ]) expect(isApprovedOrigin(url, origins), url).toBe(false);
  });
});

describe('UNIT-13 내부 주소', () => {
  it('내부망과 http(s)가 아닌 주소를 거절한다', () => {
    for (const url of [
      'http://localhost/', 'http://a.localhost:3000/', 'http://localhost./', 'http://127.0.0.1/', 'http://127.1/', 'http://2130706433/', 'http://0x7f.1/',
      'http://0.0.0.0/', 'http://10.1.2.3/', 'http://172.16.0.1/', 'http://172.31.255.255/', 'http://192.168.0.1/', 'http://169.254.169.254/latest/',
      'http://100.64.0.1/', 'http://224.0.0.1/', 'http://[::1]/', 'http://[::]/', 'http://[::ffff:127.0.0.1]/', 'http://[fe80::1]/', 'http://[fd00::1]/',
      'http://[64:ff9b::a00:1]/', 'http://intranet/', 'http://printer.local/', 'http://a.internal/', 'file:///etc/passwd', 'ftp://good.kr/', 'chrome://settings',
      'data:text/html,a', 'https://user:pw@good.kr/', '없는 주소',
    ]) expect(checkAddress(url).ok, url).toBe(false);
  });
  it('공개 주소는 허용한다', () => {
    for (const url of ['https://www.data.go.kr/a', 'http://openapi.seoul.go.kr:8088/', 'https://8.8.8.8/', 'http://172.32.0.1/', 'https://[2606:4700:4700::1111]/']) {
      expect(checkAddress(url).ok, url).toBe(true);
    }
  });
  it('테스트용 예외는 정확한 출처에만 적용한다', () => {
    const testOrigins = ['http://127.0.0.1:4100'];
    expect(checkAddress('http://127.0.0.1:4100/a', { testOrigins }).ok).toBe(true);
    expect(checkAddress('http://127.0.0.1:4101/a', { testOrigins }).ok).toBe(false);
    expect(checkAddress('http://localhost:4100/a', { testOrigins }).ok).toBe(false);
    expect(checkAddress('file:///a', { testOrigins: ['null'] }).ok).toBe(false);
  });
  it('DNS 결과로 받은 IP를 검사할 수 있다', () => {
    for (const ip of ['10.0.0.1', '::1', '::ffff:10.0.0.1', 'fe80::1%eth0', '이상한 값', '']) expect(isPublicIp(ip), ip).toBe(false);
    for (const ip of ['8.8.8.8', '2606:4700:4700::1111']) expect(isPublicIp(ip), ip).toBe(true);
  });
});

it('같은 기관의 주소인지 짐작하고, 애매하면 다르다고 본다', () => {
  for (const [a, b] of [['https://www.data.go.kr', 'http://apis.data.go.kr/x'], ['https://data.seoul.go.kr', 'http://openapi.seoul.go.kr:8088'], ['https://home.example.org', 'https://api.example.org']] as const) {
    expect(isSameSite(a, b), b).toBe(true);
  }
  for (const [a, b] of [['https://www.data.go.kr', 'https://evil.go.kr'], ['https://www.data.go.kr', 'https://data.go.kr.evil.kr'], ['https://good.co.kr', 'https://evil.co.kr'],
    ['https://a.co.uk', 'https://b.co.uk'], ['http://127.0.0.1:1', 'http://127.0.0.1:2'], ['https://go.kr', 'https://go.kr'], ['x', 'x']] as const) {
    expect(isSameSite(a, b), b).toBe(false);
  }
});
