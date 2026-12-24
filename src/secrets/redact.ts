import type { Phase } from '../shared/types.ts';
import { canonical, type SecretVault } from './vault.ts';

// 화면, 오류, API 응답의 글자를 모델이나 로그로 보내기 전에 반드시 거치는 곳(docs/SECURITY.md 3장).

interface Context { vault: SecretVault; minLength: number }

const URL_LIKE = /(https?:\/\/[^\s"'<>]+|(?<![\w.@-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\/[^\s"'<>]*)/gi;
const JWT = /eyJ[\w-]+\.[\w-]+\.[\w-]+/g;
// JSON은 /를 \/로, +와 =를 \u002b와 \u003d로 적기도 한다.
const TOKEN = /(?:[A-Za-z0-9+/_-]|%[0-9A-Fa-f]{2}|\\\/|\\u002[bf])+(?:=|\\u003d){0,2}/gi;
const unescapeJson = (text: string) =>
  text.replace(/\\\/|\\u002f/gi, '/').replace(/\\u002b/gi, '+').replace(/\\u003d/gi, '=');
const EMAIL = /[\w.+-]{1,64}(?:@|%40)[\w-]{1,63}(?:\.[\w-]{1,63})+/gi;
const PHONE = /(?<!\d)(?:\+?82[-. ]?\(?0?\)?|0)1[016789][-. )]?\d{3,4}[-. ]?\d{4}(?!\d)/g;
const SECRET_PARAM = /key|token|secret|auth|sig/i;
const MAX_NESTING = 5;

export function redact(text: string, { vault, phase }: { vault: SecretVault; phase: Phase }): string {
  const ctx = { vault, minLength: phase === 'retrieve' ? 16 : 32 };
  return redactText(vault.mask(text), ctx, 0);
}

function redactText(text: string, ctx: Context, depth: number): string {
  return text.split(URL_LIKE).map((part, i) => (i % 2 ? redactUrl(part, ctx, depth) : redactPlain(part, ctx, depth))).join('');
}

function redactPlain(text: string, ctx: Context, depth: number): string {
  return text
    .replace(JWT, (m) => ctx.vault.register(m))
    .replace(TOKEN, (m) => redactToken(m, ctx, depth))
    .replace(EMAIL, '[이메일]')
    .replace(PHONE, '[전화번호]');
}

function looksRandom(value: string): boolean {
  if (!/[A-Za-z]/.test(value)) return false;
  if (/\d/.test(value)) return true;
  // 숫자가 우연히 없는 무작위 값. 대소문자가 반반씩 섞여 있어 getUltraSrtNcst 같은 이름과 구분된다.
  const upper = value.replace(/[^A-Z]/g, '').length / value.length;
  return value.length >= 32 && upper > 0.3 && upper < 0.7;
}

function redactToken(token: string, ctx: Context, depth: number): string {
  const value = canonical(unescapeJson(token));
  if (/^[A-Za-z0-9+/_%-]+={0,2}$/.test(value)) {
    return looksRandom(value) && value.length >= ctx.minLength ? ctx.vault.register(value) : token;
  }
  // 한글 검색어처럼 인코딩된 일반 글자나 주소. 풀어서 검사하고, 가릴 것이 없으면 원래 표기를 남긴다.
  if (depth >= MAX_NESTING) return '[가림]';
  const clean = redactText(value, ctx, depth + 1);
  return clean === value ? token : clean;
}

// API 문서 주소는 테스트 호출에 필요하므로 경로 조각과 쿼리 값 단위로만 가린다.
function redactUrl(raw: string, ctx: Context, depth: number): string {
  if (depth >= MAX_NESTING) return '[가림]';
  const cut = raw.search(/[?#]/);
  const path = cut < 0 ? raw : raw.slice(0, cut);
  const rest = cut < 0 ? '' : raw.slice(cut);
  return redactPath(path, ctx, depth) + rest.replace(/([?&#;])([^&#;]*)/g, (_, mark: string, body: string) => {
    // 이름=값이 아니면 통째로 본다. #KEY==의 =는 값의 일부다.
    const [, name = '', value = ''] = /^([^=]*)=([^=].*)$/s.exec(body) ?? [];
    if (!value) return mark + redactPlain(body, ctx, depth);
    const minLength = Math.min(ctx.minLength, SECRET_PARAM.test(name) ? 16 : 20);
    return `${mark}${redactPlain(name, ctx, depth)}=${redactText(value, { ...ctx, minLength }, depth + 1)}`;
  });
}

function redactPath(path: string, ctx: Context, depth: number): string {
  const [, origin = '', rest = ''] = /^((?:https?:\/\/)?[^/]*)(.*)$/is.exec(path) ?? [];
  const cleanOrigin = redactPlain(origin, ctx, depth);
  // 인코딩하지 않은 base64 키는 안에 든 / 때문에 여러 조각으로 보인다. 어디서 시작하는지 알 수 없으니 경로를 모두 가린다.
  if (/[+=]/.test(rest)) return `${cleanOrigin}/[가림]`;
  return cleanOrigin + rest.split('/').map((s) => redactPlain(s, ctx, depth)).join('/');
}
