import fs from 'node:fs';
import { chromium } from 'playwright';
import { isAllowedUrl } from './guard.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 화면에서 조작 가능한 요소와 글자를 읽습니다. 페이지 안에서 실행됩니다.
function readPage() {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  const clean = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
  const labelOf = (el) => {
    const by = (el.getAttribute('aria-labelledby') ?? '')
      .split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.innerText).join(' ');
    const isField = ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName);
    const own = isField ? (['submit', 'button'].includes(el.type) ? el.value : '') : el.innerText;
    const tied = isField ? [...(el.labels ?? [])].map((l) => l.innerText).join(' ') : '';
    return clean(own || tied || el.getAttribute('aria-label') || by || el.title || el.placeholder || el.alt);
  };
  document.querySelectorAll('[data-apikit-ref]').forEach((el) => el.removeAttribute('data-apikit-ref'));
  const selector = 'a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=tab],[role=link],[onclick]';
  const elements = [];
  for (const el of document.querySelectorAll(selector)) {
    const choice = ['checkbox', 'radio'].includes(el.type);
    if (!visible(el) && !(choice && [...(el.labels ?? [])].some(visible))) continue;
    if (el.disabled) continue;
    const ref = elements.length + 1;
    el.setAttribute('data-apikit-ref', ref);
    const tag = el.tagName.toLowerCase();
    const href = tag === 'a' ? el.href : '';
    elements.push({
      ref,
      tag,
      type: el.type ?? '',
      name: clean(`${el.name ?? ''} ${el.id ?? ''}`),
      label: labelOf(el),
      // 일반 링크만 링크로 취급합니다. javascript:나 # 링크는 버튼과 같습니다.
      href: /^https?:/.test(href) && !el.getAttribute('href').startsWith('#') ? href : '',
      value: choice ? (el.checked ? '선택됨' : '선택 안 됨')
        : tag === 'select' ? clean(el.selectedOptions[0]?.text)
        : tag === 'textarea' || (tag === 'input' && !['submit', 'button', 'password'].includes(el.type)) ? el.value : '',
      options: tag === 'select' ? [...el.options].slice(0, 40).map((o) => clean(o.text)) : undefined,
    });
  }
  return { elements, text: document.body?.innerText.replace(/\n\s*\n+/g, '\n') ?? '', title: document.title };
}

// 사람만 해야 하는 화면인지 검사합니다.
function readHumanOnly() {
  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  if ([...document.querySelectorAll('input[type=password]')].some(visible)) return 'login';
  const captcha = 'iframe[src*=captcha],[id*=captcha i],[class*=captcha i],img[alt*=보안문자],input[placeholder*=보안문자]';
  if ([...document.querySelectorAll(captcha)].some((el) => visible(el) && el.getBoundingClientRect().height > 20)) return 'captcha';
  return null;
}

export class Browser {
  static async open({ site, ui, profileDir, headless = false, launch = {} }) {
    fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
    const options = { headless, viewport: null, acceptDownloads: false, ...launch };
    let context;
    try {
      context = await chromium.launchPersistentContext(profileDir, { channel: 'chrome', ...options });
    } catch (chromeError) {
      try {
        context = await chromium.launchPersistentContext(profileDir, options);
      } catch {
        throw new Error(
          '브라우저를 열지 못했습니다. 다른 apikit이 실행 중이면 닫고, Chrome이 없다면 `npx playwright install chromium`을 실행하세요.',
          { cause: chromeError },
        );
      }
    }
    return new Browser({ site, ui, context });
  }

  constructor({ site, ui, context }) {
    Object.assign(this, { site, ui, context, dialogs: [] });
    this.page = context.pages()[0];
    for (const page of context.pages()) this.#watch(page);
    context.on('page', (page) => {
      this.page = page;
      this.#watch(page);
    });
  }

  #watch(page) {
    page.on('close', () => {
      this.page = this.context.pages().at(-1) ?? null;
    });
    page.on('dialog', async (dialog) => {
      const message = dialog.message();
      let accepted = true;
      if (dialog.type() === 'alert') this.ui.log(`\n💬 사이트 알림: ${message}`);
      else accepted = await this.ui.approve(`사이트 확인창 "${message}"`);
      this.dialogs.push(`${message} (${dialog.type() === 'alert' ? '알림' : accepted ? '사용자가 수락' : '사용자가 거절'})`);
      await (accepted ? dialog.accept() : dialog.dismiss()).catch(() => {});
    });
  }

  takeDialogs() {
    return this.dialogs.splice(0);
  }

  async settle() {
    await this.page?.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
    await sleep(500);
  }

  async humanOnlyReason() {
    if (!this.page) throw new Error('브라우저 창이 닫혀 중단했습니다.');
    const url = this.page.url();
    if (this.site.loginUrl.test(url)) return 'login';
    if (!isAllowedUrl(this.site, url)) return 'external';
    return this.page.evaluate(readHumanOnly);
  }

  // 로그인, 보안문자, 외부 사이트는 사람에게 넘기고, 끝날 때까지 기다립니다.
  async waitForHuman({ timeoutMs = 10 * 60_000, intervalMs = 1000 } = {}) {
    const reason = await this.#reasonOrBusy();
    if (!reason) return null;
    // 잠깐 거쳐 가는 이동 화면일 수 있으니 한 번 더 확인합니다.
    await sleep(intervalMs);
    const current = await this.#reasonOrBusy();
    if (!current) return null;

    await this.page?.bringToFront().catch(() => {});
    const guide = {
      login: '열린 브라우저에서 로그인해 주세요. 비밀번호는 apikit에 전달되지 않습니다.',
      captcha: '열린 브라우저에서 보안문자나 본인인증을 완료해 주세요.',
      external: `허용되지 않은 사이트(${this.#host()})입니다. 필요한 작업을 마치고 ${this.site.name}로 돌아와 주세요.`,
      busy: '화면이 멈춘 것 같습니다. 브라우저를 확인해 주세요.',
    };
    this.ui.handoff(guide[current]);

    const deadline = Date.now() + timeoutMs;
    for (let clear = 0; clear < 2; ) {
      if (Date.now() > deadline) throw new Error('10분 동안 완료되지 않아 중단했습니다.');
      await sleep(intervalMs);
      clear = (await this.#reasonOrBusy()) ? 0 : clear + 1;
    }
    this.ui.log('✅ 확인했습니다. 이어서 진행합니다.');
    return current;
  }

  // 페이지 이동 중에는 검사가 실패할 수 있습니다. 창이 닫힌 경우는 그대로 오류로 올립니다.
  async #reasonOrBusy() {
    try {
      return await this.humanOnlyReason();
    } catch (error) {
      if (!this.page || this.context.pages().length === 0) throw error;
      return 'busy';
    }
  }

  #host() {
    try {
      return new URL(this.page.url()).host || '빈 화면';
    } catch {
      return '알 수 없음';
    }
  }

  async snapshot() {
    const data = await this.page.evaluate(readPage);
    return { url: this.page.url(), ...data };
  }

  // 승인 직전에 지금 화면의 실제 요소를 다시 읽습니다.
  locator(ref) {
    return this.page.locator(`[data-apikit-ref="${Number(ref)}"]`);
  }

  async goto(url) {
    await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  }

  async click(ref) {
    const target = this.locator(ref);
    await target.click({ trial: true, timeout: 5000 });
    // 확인창에 사용자가 답할 때까지 클릭이 끝나지 않을 수 있어 제한 시간을 두지 않습니다.
    await target.click({ timeout: 0, noWaitAfter: true });
  }

  async setChecked(ref, checked) {
    await this.locator(ref).evaluate((el, want) => {
      if (el.checked !== want) el.click();
    }, checked);
  }

  close() {
    return this.context.close();
  }
}
