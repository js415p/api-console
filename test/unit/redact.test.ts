import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { redact } from '../../src/secrets/redact.ts';
import { SecretVault } from '../../src/secrets/vault.ts';
import type { Phase } from '../../src/shared/types.ts';

// 테스트마다 만드는 가짜 키. +와 /가 반드시 들어간다.
const base64Key = () => `${randomBytes(20).toString('hex')}+a1/${randomBytes(30).toString('hex')}Z9==`;
const hexKey = () => `a1${randomBytes(31).toString('hex')}`;

const setup = (phase: Phase = 'apply') => {
  const vault = new SecretVault();
  return { vault, clean: (text: string) => redact(text, { vault, phase }) };
};

describe('키 가림', () => {
  it('UNIT-07 base64, URL 인코딩, 64자리 16진수 키를 가린다', () => {
    for (const shown of [base64Key(), encodeURIComponent(base64Key()), hexKey()]) {
      const { clean } = setup();
      expect(clean(`일반 인증키: ${shown} 복사`)).toBe('일반 인증키: [SECRET_1] 복사');
    }
  });
  it('UNIT-08 원문과 인코딩본은 같은 번호이고 원문으로 보관한다', () => {
    const key = base64Key();
    const encoded = encodeURIComponent(key);
    for (const text of [`${key} | ${encoded}`, `${encoded} | ${key}`, `${key} | ${encoded.toLowerCase().includes('%2b') ? encoded.replace(/%../g, (m) => m.toLowerCase()) : encoded}`]) {
      const { clean, vault } = setup();
      expect(clean(text)).toBe('[SECRET_1] | [SECRET_1]');
      expect(vault.reveal('[SECRET_1]')).toBe(key);
    }
  });
  it('다른 키에는 다른 번호를 쓴다', () => {
    const { clean, vault } = setup();
    const [a, b] = [hexKey(), base64Key()];
    expect(clean(`${a} ${b} ${a}`)).toBe('[SECRET_1] [SECRET_2] [SECRET_1]');
    expect(vault.reveal('[SECRET_2]')).toBe(b);
  });
  it('이름=값에서 값만 보관한다', () => {
    const key = base64Key();
    const { clean, vault } = setup();
    expect(clean(`serviceKey=${key}`)).toBe('serviceKey=[SECRET_1]');
    expect(vault.reveal('[SECRET_1]')).toBe(key);
  });
  it('주소의 경로와 쿼리에 든 키를 가리고 나머지는 남긴다', () => {
    const [key, hex] = [base64Key(), hexKey()];
    const { clean, vault } = setup();
    expect(clean(`https://a.example.kr/v1/${hex}/json?serviceKey=${encodeURIComponent(key)}&nx=55`)).toBe(
      'https://a.example.kr/v1/[SECRET_1]/json?serviceKey=[SECRET_2]&nx=55',
    );
    expect(vault.reveal('[SECRET_2]')).toBe(key);
    const inner = encodeURIComponent(`https://b.example.kr/?k=${hex}`);
    expect(clean(`https://a.example.kr/go?next=${inner}`)).not.toContain(hex);
  });
  it('이미 아는 키는 짧거나 일부만 인코딩돼도 가린다', () => {
    const { clean, vault } = setup();
    vault.register('ab/c+12=');
    for (const form of ['ab/c+12=', 'ab%2Fc%2B12%3D', 'ab%2fc+12%3d', 'ab%252Fc%252B12%253D', 'ab\\/c+12=']) {
      expect(clean(`x ${form} y`), form).toBe('x [SECRET_1] y');
    }
  });
  it('JSON 응답의 역슬래시 표기도 한 덩어리로 가린다', () => {
    const key = base64Key();
    for (const shown of [key.replaceAll('/', '\\/'), key.replaceAll('+', '\\u002b').replaceAll('=', '\\u003D')]) {
      const { clean, vault } = setup();
      expect(clean(`{"k":"${shown}"}`)).toBe('{"k":"[SECRET_1]"}');
      expect(vault.reveal('[SECRET_1]')).toBe(key);
    }
  });
  it('# 뒤의 키는 끝의 =까지 보관한다', () => {
    const key = base64Key();
    const { clean, vault } = setup();
    expect(clean(`https://a.example.kr/#${key}`)).toBe('https://a.example.kr/#[SECRET_1]');
    expect(vault.reveal('[SECRET_1]')).toBe(key);
  });
  it('경로에서 /로 쪼개진 base64 키는 조각도 남기지 않고, 잘못된 조각을 보관하지도 않는다', () => {
    const { clean, vault } = setup('retrieve');
    expect(clean('https://a.example.kr/v1/aB3dE6gH/jK2mN5pQ8rS1tU4vW7/xY+z0A==/json')).toBe('https://a.example.kr/[가림]');
    expect(vault.size).toBe(0);
  });
  it('숫자가 우연히 없는 무작위 키도 가리되, 긴 영문 이름은 남긴다', () => {
    const { clean } = setup();
    expect(clean('HdNXEJlENRxFlXqhaDXpJydNqkdkLEUmqaCUZOdtbRQ')).toBe('[SECRET_1]');
    expect(clean('getUltraShortTermForecastInformationList')).toBe('getUltraShortTermForecastInformationList');
  });
  it('인코딩된 값을 직접 넣어도 원문으로 보관한다', () => {
    const vault = new SecretVault();
    expect(vault.register('a%2Fb%2B1')).toBe(vault.register('a/b+1'));
    expect(vault.reveal('[SECRET_1]')).toBe('a/b+1');
  });
  it('JWT는 한 덩어리로 가린다', () => {
    const jwt = `eyJ${randomBytes(12).toString('hex')}.eyJ${randomBytes(20).toString('hex')}.${randomBytes(20).toString('hex')}`;
    const { clean, vault } = setup();
    expect(clean(`토큰 ${jwt}`)).toBe('토큰 [SECRET_1]');
    expect(vault.reveal('[SECRET_1]')).toBe(jwt);
  });
  it('UNIT-11 retrieve에서는 16자 이상을 가린다', () => {
    for (const key of ['a1b2c3d4e5f6a7b8', '7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2']) {
      expect(setup('retrieve').clean(`키 ${key}`)).toBe('키 [SECRET_1]');
      expect(setup('apply').clean(`키 ${key}`)).toBe(`키 ${key}`);
    }
    expect(setup('retrieve').clean('a1b2c3d4e5f6a7b')).toBe('a1b2c3d4e5f6a7b');
  });
});

it('UNIT-09 이메일과 휴대전화 번호를 가린다', () => {
  const { clean } = setup();
  expect(clean('hong.gd+a@example.co.kr / 010-1234-5678 / 01012345678 / +82 10-1234-5678')).toBe(
    '[이메일] / [전화번호] / [전화번호] / [전화번호]',
  );
  const url = clean('https://a.example.kr/u?mail=hong%40example.com&tel=010-1234-5678');
  expect(url).not.toMatch(/hong|1234/);
});

it('UNIT-10 일반 문장과 API 문서 주소는 그대로 둔다', () => {
  const { clean, vault } = setup();
  for (const text of [
    '기상청 단기예보 조회서비스는 2021년 7월부터 하루 10,000건까지 무료입니다. (문의: 02-1234-5678)',
    'https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getUltraSrtNcst',
    'apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getUltraSrtNcst',
    'https://www.data.go.kr/data/15084084/openapi.do',
    `https://www.example.kr/list?keyword=${encodeURIComponent('기상청 단기예보 2.0 조회서비스')}&page=1`,
    'https://a.example.kr/v1?serviceKey=인증키&base_date=20261224&base_time=0600',
  ]) expect(clean(text)).toBe(text);
  expect(vault.size).toBe(0);
});

it('작업이 끝나면 보관함을 비우고, 실수로 출력해도 값이 나오지 않는다', () => {
  const { clean, vault } = setup();
  const key = hexKey();
  clean(key);
  expect(JSON.stringify(vault)).not.toContain(key);
  vault.clear();
  expect(vault.reveal('[SECRET_1]')).toBeUndefined();
  expect(vault.size).toBe(0);
});

it('아주 긴 글도 빠르게 처리한다', () => {
  const { clean } = setup();
  const started = performance.now();
  for (const text of ['a'.repeat(200_000), 'a.'.repeat(100_000), '%41'.repeat(60_000), 'https://'.repeat(20_000)]) clean(text);
  expect(performance.now() - started).toBeLessThan(2000);
});
