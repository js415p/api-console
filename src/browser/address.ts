import { BlockList, isIP } from 'node:net';

// 주소 규칙(docs/SECURITY.md 2장의 출처 규칙). 문자열이 아니라 URL 해석 결과로 비교한다.

const parse = (raw: string): URL | null => {
  if (!URL.canParse(raw)) return null;
  const url = new URL(raw);
  return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null;
};

/** 프로토콜, 호스트, 포트가 모두 같을 때만 참이다. */
export function isApprovedOrigin(raw: string, origins: readonly string[]): boolean {
  const url = parse(raw);
  return url !== null && origins.includes(url.origin);
}

const blocked4 = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked4.addSubnet(net, bits, 'ipv4');

// IPv4를 품은 주소(::ffff:, 64:ff9b::, 2002:: 등)는 안쪽 주소로 우회할 수 있어 통째로 막는다.
const blocked6 = new BlockList();
for (const [net, bits] of [
  ['::', 96], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32], ['2001:db8::', 32],
  ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) blocked6.addSubnet(net, bits, 'ipv6');

/** 인터넷에서 쓰는 IP인지 본다. DNS로 얻은 결과에도 쓴다. 모르는 형식은 거짓이다. */
export function isPublicIp(ip: string): boolean {
  if (ip.includes('%')) return false;
  const version = isIP(ip);
  if (version === 4) return !blocked4.check(ip, 'ipv4');
  if (version === 6) return !blocked6.check(ip, 'ipv6');
  return false;
}

/**
 * 같은 기관의 주소로 볼 수 있는지 본다. apis.data.go.kr과 www.data.go.kr은 같고, evil.kr은 다르다.
 * 공개 접미사 목록 없이 짐작하므로, 애매하면(go.kr, co.uk처럼 짧은 이름) 다르다고 본다.
 */
export function isSameSite(a: string, b: string): boolean {
  const site = (raw: string) => {
    const url = parse(raw);
    if (!url) return null;
    if (isIP(url.hostname.replace(/^\[|\]$/g, ''))) return url.host;
    const labels = url.hostname.replace(/\.$/, '').split('.');
    const [second = '', top = ''] = labels.slice(-2);
    const size = top.length === 2 && second.length <= 3 ? 3 : 2;
    return labels.length >= size ? labels.slice(-size).join('.') : null;
  };
  const left = site(a);
  return left !== null && left === site(b);
}

const LOCAL_NAME = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|home\.arpa)$/;

export type AddressCheck = { ok: true } | { ok: false; reason: string };

/**
 * 에이전트가 열어도 되는 공개 주소인지 본다. 이름이 사설 IP로 풀리는 경우는 여기서 알 수 없으므로,
 * 키를 보내는 호출은 연결할 IP도 isPublicIp로 검사해야 한다.
 */
export function checkAddress(raw: string, options: { testOrigins?: readonly string[] | undefined } = {}): AddressCheck {
  const url = parse(raw);
  if (!url) return { ok: false, reason: 'http(s) 주소만 열 수 있습니다.' };
  if (options.testOrigins?.includes(url.origin)) return { ok: true };
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const isPublic = isIP(host) ? isPublicIp(host) : host.includes('.') && !LOCAL_NAME.test(host);
  return isPublic ? { ok: true } : { ok: false, reason: '내부망 주소는 열 수 없습니다.' };
}
