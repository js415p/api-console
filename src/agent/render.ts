import type { PageView, ViewElement } from '../browser/session.ts';
import { redact } from '../secrets/redact.ts';
import type { SecretVault } from '../secrets/vault.ts';
import type { Phase } from '../shared/types.ts';
import { isSecretField } from './policy.ts';

export const MAX_ELEMENTS = 250;
export const MAX_TEXT = 10_000;

export interface RenderContext { vault: SecretVault; phase: Phase }

/** 웹에서 온 글을 모델이나 로그로 보낼 때 쓰는 유일한 통로. 자리표시와 <page> 경계를 흉내 내지 못하게 한 뒤 가린다. */
export function fromWeb(text: string, ctx: RenderContext): string {
  return redact(text.replace(/\[(?=SECRET_)/g, '(').replace(/<(?=\/?page\b)/gi, '‹'), ctx);
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').replaceAll('"', "'").trim();

function describe(el: ViewElement, clean: (s: string) => string): string {
  const quote = (s: string, max: number) => `"${oneLine(clean(s)).slice(0, max)}"`;
  const label = quote(el.label, 120);
  if (el.href) return `[${el.ref}] 링크 ${label} → ${oneLine(clean(el.href))}`;
  if (['checkbox', 'radio'].includes(el.type)) return `[${el.ref}] ${el.type === 'radio' ? '라디오' : '체크'} ${label} ${el.value}`;
  if (el.tag === 'select') return `[${el.ref}] 선택 ${label} 값=${quote(el.value, 200)} 항목=[${(el.options ?? []).map((o) => quote(o, 60)).join(', ')}]`;
  if (el.tag === 'textarea' || (el.tag === 'input' && !['submit', 'button', 'reset', 'image'].includes(el.type))) {
    return `[${el.ref}] 입력 ${el.tag === 'input' ? el.type : 'textarea'} ${label} ${isSecretField(el) ? '(민감한 입력란)' : `값=${quote(el.value, 200)}`}`;
  }
  return `[${el.ref}] 버튼 ${label}`;
}

export function renderPage(view: PageView, ctx: RenderContext): string {
  const clean = (s: string) => fromWeb(s, ctx);
  // 링크에서 쪼개진 키가 본문보다 먼저 나올 수 있다. 전체를 한 번 훑어 키를 보관함에 넣은 뒤 글을 만든다.
  clean([view.text, view.title, ...view.elements.flatMap((e) => [e.value, e.label, e.href])].join('\n'));

  const lines = view.elements.slice(0, MAX_ELEMENTS).map((e) => describe(e, clean));
  if (view.elements.length > MAX_ELEMENTS) lines.push(`(요소 ${view.elements.length - MAX_ELEMENTS}개 생략)`);
  return `<page url="${oneLine(clean(view.url))}" title="${oneLine(clean(view.title)).slice(0, 200)}">\n${lines.join('\n')}\n---\n${clean(view.text).slice(0, MAX_TEXT)}\n</page>`;
}
