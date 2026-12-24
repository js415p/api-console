import type { Frame, JSHandle, Page } from 'playwright';

export interface PageElement {
  tag: string;
  type: string;
  name: string;
  label: string;
  href: string;
  autocomplete: string;
  download: boolean;
  formAction: string;
  value: string;
  options?: string[];
}

interface FrameApi {
  els: Element[];
  data: { elements: PageElement[]; text: string };
  describe: (el: Element) => PageElement;
  fields: () => PageElement[];
}

/** 페이지 안에서 실행된다. 요소 참조를 함께 돌려줘, 나중에 같은 요소를 다시 확인하고 조작할 수 있다. */
function collect(): FrameApi {
  const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  };
  const labelOf = (el: HTMLElement) => {
    const by = clean((el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)
      .map((id) => document.getElementById(id)?.innerText).join(' '));
    const aria = clean(el.getAttribute('aria-label'));
    if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
      const own = ['submit', 'button', 'reset'].includes(el.type) ? clean(el.value) : '';
      const tied = clean([...(el.labels ?? [])].map((l) => l.innerText).join(' '));
      const named = own || tied || aria || by || clean(el.title) || clean(el.getAttribute('placeholder')) || clean(el.getAttribute('alt'));
      // 표로 만든 신청서는 같은 줄의 제목 칸이 이름이다. 체크박스는 추측한 이름으로 승인을 건너뛰지 않게 이름 없음으로 둔다.
      if (named || ['checkbox', 'radio', 'submit', 'button', 'reset', 'image'].includes(el.type)) return named;
      const cell = el.closest('td,dd');
      return clean((cell?.closest('tr')?.querySelector('th') ?? cell?.previousElementSibling as HTMLElement | null)?.innerText);
    }
    const alt = clean([...el.querySelectorAll('img[alt]')].map((i) => i.getAttribute('alt')).join(' '));
    const text = clean(el.innerText) || alt;
    // 보이는 글자와 보조 이름이 다르면 둘 다 남긴다. 한쪽만 보고 안전하다고 판단하지 않기 위해서다.
    const extra = [aria, by].filter((s) => s && s !== text);
    return text ? [text, ...extra.map((s) => `(${s})`)].join(' ') : extra[0] ?? clean(el.title);
  };
  const describe = (node: Element): PageElement => {
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();
    const type = (el as HTMLInputElement).type ?? '';
    const href = el instanceof HTMLAnchorElement ? el.href : '';
    const form = (el as HTMLInputElement).form;
    const submits = form && ['submit', 'image'].includes(type);
    const action = submits ? new URL(el.getAttribute('formaction') ?? form.getAttribute('action') ?? '', document.baseURI).href : '';
    let value = '';
    if (el instanceof HTMLSelectElement) value = clean(el.selectedOptions[0]?.text);
    else if (el instanceof HTMLTextAreaElement) value = el.value;
    else if (el instanceof HTMLInputElement) {
      if (['checkbox', 'radio'].includes(type)) value = el.checked ? '선택됨' : '선택 안 됨';
      else if (!['password', 'submit', 'button', 'reset', 'image', 'file'].includes(type)) value = el.value;
    }
    return {
      tag, type, value,
      name: clean(`${el.getAttribute('name') ?? ''} ${el.id}`),
      label: labelOf(el),
      href: /^https?:/.test(href) && !(el.getAttribute('href') ?? '').trim().startsWith('#') ? href : '',
      autocomplete: el.getAttribute('autocomplete') ?? '',
      download: el.hasAttribute('download'),
      formAction: /^https?:/.test(action) ? action : '',
      ...(el instanceof HTMLSelectElement ? { options: [...el.options].slice(0, 40).map((o) => clean(o.text)) } : {}),
    };
  };
  const roots = () => {
    const all: (Document | ShadowRoot)[] = [document];
    for (const root of all) for (const el of root.querySelectorAll('*')) if (el.shadowRoot) all.push(el.shadowRoot);
    return all;
  };
  const query = (selector: string) =>
    roots().flatMap((r) => [...r.querySelectorAll(selector)]).filter((el) => {
      const field = el as HTMLInputElement;
      const boxed = ['checkbox', 'radio'].includes(field.type) && [...(field.labels ?? [])].some(visible);
      return !field.disabled && (visible(el) || boxed);
    });

  const els = query('a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=tab],[role=link],[onclick]');
  const shadowText = roots().slice(1).flatMap((r) => [...r.children].map((c) => (c as HTMLElement).innerText ?? ''));
  const text = [document.body?.innerText ?? '', ...shadowText].join('\n').replace(/\n\s*\n+/g, '\n');
  return {
    els,
    data: { elements: els.map(describe), text: text.slice(0, 100_000) },
    describe,
    fields: () => query('input:not([type=hidden]),select,textarea').map(describe),
  };
}

export interface ElementRef { frame: JSHandle<FrameApi>; index: number }
export interface Snapshot { elements: { ref: ElementRef; element: PageElement }[]; frames: JSHandle<FrameApi>[]; text: string; title: string }

/** 주 화면과 같은 출처의 iframe만 읽는다. */
export async function takeSnapshot(page: Page): Promise<Snapshot> {
  const main = page.mainFrame();
  const originOf = (frame: Frame) => frame.evaluate(() => window.origin);
  const mainOrigin = await originOf(main);
  const frames: JSHandle<FrameApi>[] = [];
  const elements: Snapshot['elements'] = [];
  const texts: string[] = [];
  for (const frame of page.frames()) {
    try {
      if (frame !== main) {
        if (!(await (await frame.frameElement()).isVisible())) continue;
        if ((await originOf(frame)) !== mainOrigin) {
          texts.push('[읽을 수 없는 영역]');
          continue;
        }
      }
      const handle = await frame.evaluateHandle(collect);
      const data = await handle.evaluate((api) => api.data);
      frames.push(handle);
      data.elements.forEach((element, index) => elements.push({ ref: { frame: handle, index }, element }));
      texts.push(data.text);
    } catch (error) {
      if (frame === main) throw error;
    }
  }
  return { elements, frames, text: texts.join('\n'), title: await page.title() };
}

/** 같은 요소의 지금 상태. 화면이 이동했거나 요소가 사라졌으면 null이다. */
export async function describeNow({ frame, index }: ElementRef): Promise<PageElement | null> {
  try {
    return await frame.evaluate((api, i) => {
      const el = api.els[i];
      return el?.isConnected ? api.describe(el) : null;
    }, index);
  } catch {
    return null;
  }
}

export async function fieldsNow(frames: JSHandle<FrameApi>[]): Promise<PageElement[]> {
  const all = await Promise.all(frames.map((f) => f.evaluate((api) => api.fields()).catch(() => [])));
  return all.flat();
}
