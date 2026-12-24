import { randomUUID } from 'node:crypto';
import { isApprovedOrigin } from '../browser/address.ts';
import { findLoginArea } from '../browser/loginPanel.ts';
import { BrowserClosedError, originOf, type BrowserSession, type Inspection, type PageView, type ViewElement } from '../browser/session.ts';
import type { KeyStore } from '../secrets/keyStore.ts';
import { SecretVault } from '../secrets/vault.ts';
import type { Candidate, JobStatus, Phase, ResultCode, TestRequest, UserGateway, UserWait } from '../shared/types.ts';
import { failureOf, orAbort, sleep, withRetry } from './ask.ts';
import { addUsage, modelReplySchema, type ModelClient, type ModelImage, type ModelReply, type ModelRequest, type ToolUse, type Usage } from './model.ts';
import { decide, decideDialog, isConsentGiven, isSecretField, type Decision, type PolicyField, type ToolCall } from './policy.ts';
import { systemPrompt, userPrompt } from './prompt.ts';
import { fromWeb, renderPage } from './render.ts';
import { callOnce, judge, type TestVerdict } from './testCall.ts';
import { isBuilt, TOOL_INPUTS, toolSpecs, type ToolInput } from './tools.ts';

export interface JobLog {
  at: string; step: number; phase: Phase; event: string;
  target?: string; verdict?: string; result?: string; tokens?: number;
}

/** 작업을 이어서 할 때 필요한 것. 화면, 승인, 키 원문은 들어 있지 않다. */
export interface Checkpoint {
  phase: Phase; steps: number;
  usage: Usage;
  keyRef: string | null;
  returned: boolean;
}

export interface RunJobOptions {
  request: string;
  purpose?: string;
  candidate: Candidate;          // 사용자가 고르고 발급 사이트를 확인한 후보
  envName: string;
  browser: BrowserSession;
  gateway: UserGateway;
  model: ModelClient;
  keyStore: KeyStore;
  signal?: AbortSignal;
  testOrigins?: readonly string[];
  maxSteps?: number;
  /** API를 찾는 데 이미 쓴 만큼. 단계 제한과 사용량에 더한다 */
  spent?: { steps: number; usage: Usage };
  /** 일시 중지한 작업을 이어서 할 때 */
  from?: Checkpoint;
  /** 단계가 바뀌거나 사용자 대기가 시작되고 끝날 때 */
  onProgress?: (state: Checkpoint, wait: UserWait | null) => void;
  retryMs?: number;
  /** 콘솔 안 로그인 패널을 쓸 수 있는지. 아니면 언제나 작업용 Chrome 창으로 넘긴다 */
  panel?: boolean;
  /** 시작할 때 테스트 호출을 알리고 동의받았는지 */
  testCallAgreed?: boolean;
  pollMs?: number;
  settleMs?: number;
  log?: (entry: JobLog) => void;
}

export interface JobOutcome extends Checkpoint {
  status: Extract<JobStatus, 'succeeded' | 'failed' | 'paused' | 'cancelled'>;
  code: ResultCode; message: string;
  test: TestRequest | null;
}

type Ending = { code: ResultCode; message: string; status?: JobOutcome['status'] };
const STATUS: Partial<Record<ResultCode, JobOutcome['status']>> = {
  connected: 'succeeded', key_saved_test_pending: 'succeeded', provider_review: 'paused', cancelled: 'cancelled',
};
type ElementTool = 'click' | 'fill' | 'select' | 'set_checked';
type Handoff = Extract<UserWait, { kind: 'login' | 'takeover' }>;

const REJECTED = '사용자가 거절했습니다. 같은 동작을 다시 시도하지 마세요.';
const CHANGED = '그 사이 화면이 바뀌어 실행하지 않았습니다. 새 화면을 보고 다시 판단하세요.';
const BY_HAND = '사용자가 화면을 직접 진행했거나 화면이 바뀌어 실행하지 않았습니다. 새 화면을 보고 다시 판단하세요.';
const HOST = /(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z0-9-]+(?::\d+)?)(?=[/?\s]|$)/gi;
const STOPPED: Ending = { code: 'cancelled', message: '사용자가 중단했습니다.' };

export function runJob(options: RunJobOptions): Promise<JobOutcome> {
  return new JobRunner(options).run();
}

class JobRunner {
  readonly #o: RunJobOptions;
  readonly #vault = new SecretVault();
  readonly #history: string[] = [];
  readonly #docOrigins: string[];
  readonly #docHosts = new Set<string>();
  readonly #approvedCalls = new Set<string>();
  readonly #signal: AbortSignal;
  #usage: Usage = { inputTokens: 0, outputTokens: 0 };
  #phase: Phase = 'apply';
  #steps = 0;
  #view: PageView | null = null;   // 모델이 마지막으로 본 화면
  #shown = '';                     // 그 화면을 가린 글
  #touched = false;                // 신청서에 무언가 입력하거나 골랐다
  #returned = false;               // go_apply를 썼는지
  #keyRef: string | null = null;
  #tested: TestVerdict | null = null;
  #result = '';                    // 방금 실행한 결과
  readonly #waits: UserWait[] = [];
  #tried: TestRequest | null = null;   // 마지막으로 테스트한 요청
  #humanTurn = false;              // 사용자가 화면을 직접 조작하는 중
  #image: ModelImage | undefined;  // 다음 요청에 한 번만 붙인다
  #stuck = { action: '', page: '', count: 0 };

  constructor(options: RunJobOptions) {
    this.#o = options;
    this.#signal = options.signal ?? new AbortController().signal;
    this.#docOrigins = [...new Set([options.candidate.docsUrl, ...options.candidate.evidenceUrls].map(originOf))];
    const { from, spent } = options;
    if (spent) {
      this.#steps = spent.steps;
      this.#usage = { ...spent.usage };
    }
    if (from) {
      this.#phase = from.phase;
      this.#steps = from.steps;
      this.#usage = { ...from.usage };
      this.#keyRef = from.keyRef;
      this.#returned = from.returned;
      this.#touched = true; // 어디까지 했는지 모르므로 조심스러운 쪽으로 본다
    }
  }

  async run(): Promise<JobOutcome> {
    const { browser } = this.#o;
    browser.signal = this.#signal;
    browser.onDialog = (d, closed) => this.#onDialog(d, closed);
    let ending: Ending;
    try {
      ending = await this.#work();
    } catch (error) {
      ending = failureOf(error, this.#signal, browser.closed);
    } finally {
      this.#vault.clear();
      browser.forget();
      browser.signal = undefined;
      browser.onDialog = (d) => Promise.resolve({ accept: d.type === 'alert' });
    }
    this.#log('끝', { result: ending.code });
    return { ...ending, status: ending.status ?? STATUS[ending.code] ?? 'failed', test: this.#tried, ...this.#checkpoint() };
  }

  #checkpoint(): Checkpoint {
    return { phase: this.#phase, steps: this.#steps, usage: { ...this.#usage }, keyRef: this.#keyRef, returned: this.#returned };
  }

  #progress() {
    this.#o.onProgress?.(this.#checkpoint(), this.#waits.at(-1) ?? null);
  }

  /** 대기는 겹칠 수 있다(로그인 중에 뜬 확인창 등). 안쪽 대기가 끝나면 바깥 대기가 다시 보인다. */
  async #waiting<T>(wait: UserWait, run: () => Promise<T>): Promise<T> {
    this.#waits.push(wait);
    this.#progress();
    try {
      return await run();
    } finally {
      this.#waits.splice(this.#waits.indexOf(wait), 1);
      this.#progress();
    }
  }

  #log(event: string, more: Partial<JobLog> = {}) {
    this.#o.log?.({ at: new Date().toISOString(), step: this.#steps, phase: this.#phase, event, ...more });
  }

  get #ctx() {
    return { vault: this.#vault, phase: this.#phase };
  }

  // ── 반복 ────────────────────────────────────────────────

  async #work(): Promise<Ending> {
    const { browser, candidate, keyStore, maxSteps = 50, settleMs = 500 } = this.#o;
    this.#signal.throwIfAborted();
    // 이미 저장한 키는 어떤 화면에 나와도 가려지게 먼저 넣어 둔다.
    const saved = this.#keyRef && (await keyStore.read(this.#keyRef));
    if (saved) this.#vault.register(saved);
    const opening = this.#policy({ tool: 'open_url', url: candidate.docsUrl }, 'normal');
    if (opening.verdict !== 'allow') return { code: 'blocked', message: opening.reason };
    await browser.goto(candidate.docsUrl);

    for (let silent = 0; this.#steps < maxSteps; ) {
      await browser.settle(settleMs);
      const page = await this.#observe();
      if (typeof page !== 'string') return page;
      if (this.#isStuck()) {
        const done = await this.#handoff({ kind: 'takeover', id: randomUUID(), reason: '같은 동작을 3번 시도했지만 화면이 바뀌지 않습니다. 작업용 Chrome에서 직접 처리해 주세요.' });
        if (done === 'cancelled') return STOPPED;
        this.#result = '사용자가 막힌 부분을 직접 처리했습니다. 새 화면을 확인하세요.';
        continue;
      }

      this.#signal.throwIfAborted();
      this.#steps++;
      const reply = await this.#ask({
        system: systemPrompt({ phase: this.#phase, request: this.#o.request, purpose: this.#o.purpose, candidate, envName: this.#o.envName }),
        prompt: userPrompt({ history: this.#history, result: this.#result, page, resumed: this.#o.from !== undefined }),
        tools: toolSpecs(this.#phase),
        ...(this.#image ? { image: this.#image } : {}),
      });
      this.#image = undefined;
      this.#usage = addUsage(this.#usage, reply.usage);
      this.#log('모델 응답', { tokens: reply.usage.inputTokens + reply.usage.outputTokens });
      if (reply.refused) return { code: 'blocked', message: '모델이 이 작업을 거절했습니다.' };

      const [first, ...rest] = reply.toolCalls;
      if (!first) {
        if (++silent >= 3) return { code: 'blocked', message: '에이전트가 다음 동작을 정하지 못했습니다.' };
        this.#result = '도구를 부르지 않았습니다. 도구를 사용해 이어가거나 finish로 끝내세요.';
        continue;
      }
      silent = 0;
      const result = await this.#execute(first);
      if (typeof result !== 'string') return result;
      this.#result = rest.length ? `${result}\n함께 부른 나머지 도구 ${rest.length}개는 실행하지 않음. 한 번에 하나만 실행합니다.` : result;
      this.#history.push(`${this.#steps}. ${first.name} ${this.#vault.mask(JSON.stringify(first.input) ?? '').slice(0, 300)} → ${result.split('\n')[0]}`);
    }
    return { code: 'step_limit', message: `${maxSteps}단계 안에 끝내지 못했습니다.` };
  }

  /** 일시적인 오류는 간격을 늘려 3번까지 다시 시도한다. */
  async #ask(request: ModelRequest): Promise<ModelReply> {
    const { model, retryMs, browser } = this.#o;
    return withRetry(async () => modelReplySchema.parse(await model.next(request, this.#signal)), {
      signal: this.#signal, closed: browser.closed, retryMs, onRetry: (n) => this.#log('모델 재시도', { result: `${n}번째` }),
    });
  }

  /** 같은 동작을 했는데 화면이 그대로인 일이 3번 이어졌는지 본다. */
  #isStuck(): boolean {
    const page = this.#shown.replace(/^\[\d+\] /gm, '');
    const { action } = this.#stuck;
    if (!action) {
      this.#stuck = { action: '', page, count: 0 };
      return false;
    }
    const unchanged = page === this.#stuck.page;
    this.#stuck.page = page;
    if (!unchanged) this.#stuck.count = 0;
    if (this.#stuck.count < 3) return false;
    this.#stuck = { action: '', page: '', count: 0 };
    return true;
  }

  #countAction(action: string) {
    this.#stuck = { ...this.#stuck, action, count: this.#stuck.action === action ? this.#stuck.count + 1 : 1 };
  }

  // ── 화면을 모델에 보내는 유일한 길 ───────────────────────────

  /** 사람 전용 화면이면 사용자에게 넘기고, 끝나면 가린 화면을 돌려준다. 사용자가 중단하거나 더 할 수 없으면 끝낸다. */
  async #observe(): Promise<string | Ending> {
    const { browser } = this.#o;
    let note = '';
    this.#view = null;
    for (;;) {
      this.#signal.throwIfAborted();
      const wait = await this.#needsHuman();
      if (wait) {
        const done = await this.#handoff(wait);
        if (done === 'cancelled') return STOPPED;
        if (done === 'done' && (await browser.screen()) === 'payment') return { code: 'blocked', message: '결제가 필요한 화면에서 멈췄습니다.' };
        browser.takeDialogs(); // 로그인 화면이나 다른 사이트에서 뜬 알림 문구는 버린다
        note = '사용자가 필요한 단계를 직접 마쳤습니다.\n';
        // 다른 사이트에 머문 채 끝냈다고 하면, 내용은 보여주지 않고 돌아갈 기회만 준다.
        if (done === 'done' && wait.kind === 'takeover' && !this.#readable(browser.url)) {
          browser.forget();
          this.#shown = '';
          return this.#compose(note, '[승인되지 않은 사이트라 화면을 보여주지 않습니다. open_url로 발급 사이트로 돌아가세요.]');
        }
        continue;
      }
      const view = await browser.read();
      // 읽는 사이 로그인 화면이나 다른 사이트로 바뀌었을 수 있다. 보내기 직전에 다시 검사한다.
      if (!this.#readable(view.url) || browser.url !== view.url || (await this.#needsHuman())) continue;

      this.#view = view;
      if (isApprovedOrigin(view.url, this.#docOrigins)) for (const [, host] of view.text.matchAll(HOST)) if (host) this.#docHosts.add(host.toLowerCase());
      this.#shown = renderPage(view, this.#ctx);
      return this.#compose(note, this.#shown);
    }
  }

  #compose(note: string, page: string): string {
    const dialogs = this.#o.browser.takeDialogs().map((d) => fromWeb(d, this.#ctx));
    return `${note}${dialogs.length ? `<page url="dialog">\n${dialogs.join('\n')}\n</page>\n` : ''}${page}`;
  }

  #readable(url: string): boolean {
    return isApprovedOrigin(url, this.#o.candidate.issueSite.origins) || isApprovedOrigin(url, this.#docOrigins);
  }

  // ── 사용자에게 넘기기 ─────────────────────────────────────

  async #needsHuman(): Promise<Handoff | null> {
    const { browser } = this.#o;
    const screen = await browser.screen();
    const origin = originOf(browser.url);
    const id = randomUUID();
    if (screen === 'login' || screen === 'captcha' || screen === 'identity') {
      const { origins } = this.#o.candidate.issueSite;
      const warning = `발급 사이트(${origins.join(', ')})와 주소가 다릅니다. 공식 로그인 주소가 맞는지 확인한 뒤 로그인하세요.`;
      return { kind: 'login', id, origin, mode: 'window', ...(isApprovedOrigin(browser.url, origins) ? {} : { warning }) };
    }
    if (screen === 'payment') return { kind: 'takeover', id, reason: '결제 화면이 나왔습니다. 에이전트는 결제하지 않습니다. 계속하려면 이 화면을 벗어나 주세요.' };
    if (!this.#readable(browser.url)) return { kind: 'takeover', id, reason: `승인하지 않은 사이트(${origin})로 이동했습니다. 필요한 일을 마치고 발급 사이트로 돌아와 주세요.` };
    return null;
  }

  /** 화면이 정상으로 돌아오면 사용자가 누르지 않아도 이어간다. */
  async #handoff(wait: Handoff): Promise<'done' | 'cancelled' | 'cleared'> {
    const { gateway, pollMs = 1000 } = this.#o;
    this.#log(wait.kind === 'login' ? '로그인 대기' : '사용자에게 넘김');
    if (wait.kind === 'login' && this.#o.panel && (await findLoginArea(this.#o.browser.page))) wait = { ...wait, mode: 'panel' };
    this.#waits.push(wait);
    this.#progress();
    this.#humanTurn = true;
    // 막혀서 넘긴 경우에는 사용자가 끝났다고 할 때까지 끼어들지 않는다.
    const automatic = (await this.#needsHuman()) !== null;
    const stop = new AbortController();
    const cleared = async (): Promise<'cleared'> => {
      if (!automatic) return new Promise(() => {});
      for (let clear = 0; clear < 2; ) {
        await sleep(pollMs);
        if (stop.signal.aborted || this.#signal.aborted) return 'cleared';
        const pending = await this.#needsHuman();
        // 로그인은 끝났지만 다른 사이트에 있으면, 로그인 대기를 끝내고 바깥에서 다시 판단한다.
        const over = wait.kind === 'login' ? pending?.kind !== 'login' : pending === null;
        clear = over ? clear + 1 : 0;
      }
      return 'cleared';
    };
    try {
      const result = await this.#orAbort(Promise.race([
        cleared(),
        gateway.handoff(wait, AbortSignal.any([stop.signal, this.#signal])).catch((): 'cancelled' => 'cancelled'),
      ]));
      if (result === 'done') await sleep(pollMs);
      return result;
    } finally {
      this.#humanTurn = false;
      stop.abort();
      this.#waits.splice(this.#waits.indexOf(wait), 1);
      this.#progress();
    }
  }

  async #onDialog({ type, message, origin }: { type: string; message: string; origin: string }, closed: AbortSignal) {
    if (decideDialog({ type, message, byUser: this.#humanTurn }).verdict === 'allow') {
      if (this.#humanTurn) this.#o.gateway.notify?.(message);
      else this.#log('사이트 알림', { target: fromWeb(message, this.#ctx).slice(0, 200) });
      return { accept: true };
    }
    const accept = await this.#approve({ action: `사이트 확인창: ${message}`, origin, fields: [] }, closed);
    if (!accept || type !== 'prompt') return { accept };
    const text = await this.#question(`사이트가 입력을 요청합니다. 넣을 값을 적어 주세요. (AI에 보내지 않습니다)\n${message}`);
    return text === null ? { accept: false } : { accept: true, text };
  }

  /** 응답 없음, 연결 끊김, 오류는 모두 거절이다. */
  async #approve(wait: Omit<Extract<UserWait, { kind: 'approval' }>, 'kind' | 'id'>, withdrawn?: AbortSignal): Promise<boolean> {
    const full = { kind: 'approval' as const, id: randomUUID(), ...wait };
    return this.#waiting(full, async () =>
{
      const moved = new Promise<false>((resolve) => withdrawn?.addEventListener('abort', () => resolve(false), { once: true }));
      const answer = Promise.resolve().then(() => this.#o.gateway.approve(full, withdrawn)).catch(() => false);
      return (await this.#orAbort(Promise.race([answer, moved]))) === true;
    });
  }

  #question(question: string): Promise<string | null> {
    const id = randomUUID();
    return this.#waiting({ kind: 'question', id, question }, () => this.#orAbort(this.#o.gateway.ask(question, id).catch(() => null)));
  }

  #orAbort<T>(work: Promise<T>): Promise<T> {
    return orAbort(work, this.#signal, this.#o.browser.closed);
  }

  // ── 도구 실행 ───────────────────────────────────────────

  #policy(call: ToolCall, screen: Parameters<typeof decide>[0]['screen'], pageUrl = this.#o.candidate.docsUrl, fields: readonly PolicyField[] = []): Decision {
    return decide({
      phase: this.#phase, screen, pageUrl, issueSite: this.#o.candidate.issueSite, docOrigins: this.#docOrigins,
      ...(this.#o.testOrigins ? { testOrigins: this.#o.testOrigins } : {}),
      docHosts: this.#docHosts, approvedCalls: this.#approvedCalls, testCallAgreed: this.#o.testCallAgreed === true, formTouched: this.#touched, fields, call,
    });
  }

  async #execute(use: ToolUse): Promise<string | Ending> {
    const name = use.name;
    const specs = toolSpecs(this.#phase).map((t) => t.name);
    if (!isBuilt(name) || !specs.includes(name)) {
      this.#log('쓸 수 없는 도구', { verdict: 'deny' });
      return `이 단계에서 쓸 수 없는 도구입니다. 쓸 수 있는 도구: ${specs.join(', ')}`;
    }
    const parsed = TOOL_INPUTS[name].safeParse(use.input);
    if (!parsed.success) {
      this.#log(name, { result: '잘못된 입력' });
      return `입력 형식이 맞지 않습니다: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join(', ').slice(0, 300)}`;
    }
    try {
      const result = await this.#dispatch(name, parsed.data);
      return result;
    } catch (error) {
      if (this.#signal.aborted || error instanceof BrowserClosedError) throw error;
      this.#log(name, { result: '실패' });
      // 브라우저 오류 문구에는 화면 내용과 입력값이 들어 있어 전달하지 않는다.
      return `실행하지 못했습니다(${error instanceof Error && error.name === 'TimeoutError' ? '시간 초과. 다른 요소에 가려졌거나 누를 수 없는 상태일 수 있습니다' : '오류'}).`;
    }
  }

  #dispatch(name: keyof typeof TOOL_INPUTS, data: unknown): Promise<string | Ending> {
    // data는 같은 이름의 스키마를 이미 통과했다.
    switch (name) {
      case 'open_url': return this.#open((data as ToolInput<'open_url'>).url);
      case 'click':
      case 'fill':
      case 'select':
      case 'set_checked': return this.#onElement(name, data as ToolInput<ElementTool>);
      case 'test_key': return this.#testKey((data as ToolInput<'test_key'>).request);
      case 'search_web': return Promise.resolve('이 단계에서 쓸 수 없는 도구입니다.');
      default: return this.#control(name, data);
    }
  }

  async #open(url: string): Promise<string> {
    const { browser } = this.#o;
    const decision = this.#policy({ tool: 'open_url', url }, await browser.screen(), browser.url);
    this.#log('open_url', { target: fromWeb(url, this.#ctx).slice(0, 200), verdict: decision.verdict });
    this.#countAction(`open_url ${url}`);
    if (decision.verdict !== 'allow') return `거부됨: ${decision.reason}`;
    await browser.goto(url);
    return '열었습니다.';
  }

  async #onElement(tool: ElementTool, input: ToolInput<ElementTool>): Promise<string> {
    const { browser } = this.#o;
    const seen = this.#view?.elements.find((e) => e.ref === input.ref);
    if (!seen) return `요소 ${input.ref}번이 최신 화면에 없습니다.`;
    this.#countAction(`${tool} ${identity(seen)}`);
    const toCall = (element: ViewElement | Inspection['element']): ToolCall => ({ ...input, tool, element }) as ToolCall;
    const target = fromWeb(seen.label, this.#ctx).slice(0, 100);
    const reason = 'reason' in input ? input.reason : '';

    let asked = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const now = await browser.inspect(input.ref);
      if (!now) return CHANGED;
      // 모델이 본 요소와 다르면 승인 창도 띄우지 않는다. 이미 물은 뒤라면 바뀐 내용으로 다시 묻는다.
      if (!asked && identity(now.element) !== identity(seen)) return CHANGED;

      const screen = await browser.screen();
      const { verdict, reason: why } = this.#policy(toCall(now.element), screen, now.url, now.fields);
      this.#log(tool, { target, verdict });
      if (verdict === 'deny') return `거부됨: ${why}`;
      if (verdict === 'handoff') return '사용자가 직접 해야 하는 화면입니다.';
      if (now.element.href && tool === 'click') {
        await browser.goto(now.element.href);
        return '링크를 열었습니다.';
      }
      if (tool === 'click') await browser.prepareClick(input.ref);
      if (verdict === 'approve') {
        asked = true;
        const watch = this.#watchElement(input.ref);
        const consents = now.fields.filter(isConsentGiven).map((f) => f.label || '이름을 알 수 없는 항목');
        const ok = await this.#approve({
          action: describeAction(tool, input, now.element), origin: originOf(now.url), fields: visibleFields(now), ...(consents.length ? { consents } : {}), ...(reason ? { agentNote: reason } : {}),
        }, watch.gone).finally(watch.stop);
        if (watch.gone.aborted) {
          this.#log(tool, { target, result: '화면이 바뀌어 승인 요청을 거둠' });
          return BY_HAND;
        }
        if (!ok) {
          this.#log(tool, { target, result: '사용자가 거절' });
          return REJECTED;
        }
      }
      const after = await browser.inspect(input.ref);
      if (!after) return CHANGED;
      if (fingerprint(after) !== fingerprint(now) || (await browser.screen()) !== screen) {
        if (verdict !== 'approve') return CHANGED;
        continue; // 승인한 내용과 다르다. 그 승인은 버리고 다시 묻는다.
      }
      return this.#perform(tool, input);
    }
    return '화면이 계속 바뀌어 실행하지 않았습니다.';
  }

  /** 승인을 기다리는 동안 사용자가 Chrome에서 직접 진행해 요소가 사라졌는지 본다. */
  #watchElement(ref: number): { gone: AbortSignal; stop: () => void } {
    const { browser, pollMs = 1000 } = this.#o;
    const gone = new AbortController();
    let watching = true;
    void (async () => {
      for (let missing = 0; watching && missing < 2; ) {
        await sleep(pollMs);
        missing = (await browser.inspect(ref).catch(() => null)) ? 0 : missing + 1;
      }
      if (watching) gone.abort();
    })();
    return { gone: gone.signal, stop: () => { watching = false; } };
  }

  async #perform(tool: ElementTool, input: ToolInput<ElementTool>): Promise<string> {
    const { browser } = this.#o;
    this.#signal.throwIfAborted();
    if (tool !== 'click') this.#touched = true;
    switch (tool) {
      case 'click': await browser.click(input.ref); return '눌렀습니다.';
      case 'fill': await browser.fill(input.ref, (input as ToolInput<'fill'>).text); return '입력했습니다.';
      case 'select': await browser.select(input.ref, (input as ToolInput<'select'>).option); return '선택했습니다.';
      case 'set_checked': await browser.setChecked(input.ref, (input as ToolInput<'set_checked'>).checked); return '설정했습니다.';
    }
  }

  async #testKey(request: ToolInput<'test_key'>['request']): Promise<string> {
    const { browser, keyStore, testOrigins } = this.#o;
    const key = this.#keyRef && (await keyStore.read(this.#keyRef));
    if (!key) return '저장된 키가 없습니다.';
    const decision = this.#policy({ tool: 'test_key', url: request.url, headers: request.headers }, await browser.screen(), browser.url);
    const target = fromWeb(request.url, this.#ctx).slice(0, 200);
    this.#log('test_key', { target, verdict: decision.verdict });
    if (decision.verdict === 'deny' || decision.verdict === 'handoff') return `거부됨: ${decision.reason}`;
    const origin = originOf(request.url);
    if (decision.verdict === 'approve') {
      const fields = Object.entries(request.headers ?? {}).map(([label, value]) => ({ label: `헤더 ${label}`, value }));
      if (origin.startsWith('http:')) fields.unshift({ label: '주의', value: 'http 주소라 키가 암호화되지 않고 전송됩니다.' });
      if (!(await this.#approve({ action: `저장한 키를 보내 테스트 호출: GET ${request.url}`, origin, fields }))) return REJECTED;
      this.#approvedCalls.add(origin);
    }
    this.#signal.throwIfAborted();
    const response = await callOnce(request, key, { testOrigins, signal: this.#signal });
    this.#tested = judge(response);
    this.#tried = request;
    this.#log('test_key', { target, result: `HTTP ${response.status} ${this.#tested}` });
    const meaning = { ok: '성공', pending: '키가 아직 등록되지 않음', failed: '실패' }[this.#tested];
    return `테스트 호출 판정: ${meaning} (HTTP ${response.status})\n<page url="api-response">\n${fromWeb(response.body, this.#ctx).slice(0, 600)}\n</page>`;
  }

  /** 화면을 조작하지 않는 도구 */
  async #control(name: Exclude<keyof typeof TOOL_INPUTS, ElementTool | 'open_url' | 'test_key' | 'search_web'>, data: unknown): Promise<string | Ending> {
    const { browser } = this.#o;
    const call: ToolCall = name === 'ask_user' ? { tool: name, question: (data as ToolInput<'ask_user'>).question } : { tool: name };
    const decision = this.#policy(call, await browser.screen(), browser.url);
    this.#log(name, { verdict: decision.verdict });
    if (decision.verdict !== 'allow') return `거부됨: ${decision.reason}`;

    switch (name) {
      case 'ask_user': {
        const { question } = data as ToolInput<'ask_user'>;
        const answer = await this.#question(question);
        return answer ? `사용자 답변: ${this.#vault.mask(answer)}` : '답변이 없습니다. finish로 끝내세요.';
      }
      case 'request_takeover': {
        const { reason } = data as ToolInput<'request_takeover'>;
        const result = await this.#handoff({ kind: 'takeover', id: randomUUID(), reason });
        return result === 'cancelled' ? STOPPED : '사용자가 처리했습니다. 새 화면을 확인하세요.';
      }
      case 'go_retrieve':
        this.#phase = 'retrieve';
        this.#progress();
        return '키를 찾는 단계로 넘어갑니다.';
      case 'go_apply':
        if (this.#returned) return '신청 단계로는 한 번만 돌아갈 수 있습니다.';
        this.#returned = true;
        this.#phase = 'apply';
        this.#progress();
        return '신청 단계로 돌아갑니다.';
      case 'screenshot':
        return this.#screenshot();
      case 'save_key':
        return this.#saveKey(data as ToolInput<'save_key'>);
      // 찾는 단계의 도구는 discover.ts가 처리한다. 이 단계의 도구 목록에도 없다.
      case 'set_goal':
      case 'propose_candidates':
        return '이 단계에서 쓸 수 없는 도구입니다.';
      case 'finish':
        return this.#finish(data as ToolInput<'finish'>);
    }
  }

  async #screenshot(): Promise<string> {
    const { browser } = this.#o;
    const REFUSED = '키나 개인정보가 보일 수 있어 이 화면은 찍을 수 없습니다. 글자로 판단하세요.';
    // 찍기 전과 후에 모두 확인한다. 그 사이 키가 나타났다면 버린다.
    const clean = async () => {
      const view = await browser.read();
      this.#view = null; // 번호를 새로 매겼으므로 모델이 본 화면은 무효다
      const parts = [view.text, view.title, view.url, ...view.elements.flatMap((e) => [e.label, e.href, e.value])];
      return !(await this.#needsHuman()) && this.#readable(view.url) && parts.every((p) => fromWeb(p, this.#ctx) === p.replace(/<(?=\/?page\b)/gi, '‹'));
    };
    if (!(await clean())) return REFUSED;
    const image = await browser.screenshot();
    if (!(await clean())) return REFUSED;
    this.#image = { mediaType: 'image/png', data: image.toString('base64') };
    return '화면을 찍었습니다. 입력란은 회색으로 덮었습니다.';
  }

  async #saveKey({ secretRef, envName }: ToolInput<'save_key'>): Promise<string> {
    const { browser, keyStore, candidate } = this.#o;
    if (envName !== this.#o.envName) return `환경변수 이름은 ${this.#o.envName}이어야 합니다.`;
    if (!this.#view || browser.url !== this.#view.url || !isApprovedOrigin(this.#view.url, candidate.issueSite.origins)) return '발급 사이트의 최신 화면에서만 저장할 수 있습니다.';
    const value = this.#shown.includes(secretRef) ? this.#vault.reveal(secretRef) : undefined;
    if (value === undefined) return '현재 화면에 없는 자리표시입니다.';
    const ref = `key-${randomUUID()}`;
    await keyStore.save(ref, value);
    this.#keyRef = ref;
    this.#phase = 'verify';
    this.#progress();
    return '키를 저장했습니다. 공식 문서를 보고 test_key로 한 번 확인하세요.';
  }

  #finish({ code, message }: ToolInput<'finish'>): string | Ending {
    if (code === 'connected' && this.#tested !== 'ok') return '거부됨: 테스트 호출이 성공했을 때만 connected로 끝낼 수 있습니다.';
    if (code === 'key_saved_test_pending' && !this.#keyRef) return '거부됨: 저장한 키가 없습니다.';
    return { code, message: this.#vault.mask(message) };
  }
}

const identity = (e: Inspection['element']) => JSON.stringify([e.tag, e.type, e.name, e.label, e.href, e.formAction]);

/** 승인한 내용 전체. 출처, 요소, 입력값 중 하나라도 바뀌면 달라진다. 값은 비교에만 쓰고 밖으로 내보내지 않는다. */
const fingerprint = (i: Inspection) => JSON.stringify([originOf(i.url), identity(i.element), i.element.value, i.fields.map((f) => [identity(f), f.value])]);

function visibleFields({ fields }: Inspection): { label: string; value: string }[] {
  return fields
    .filter((f) => f.type !== 'submit' && f.type !== 'button' && !isConsentGiven(f) && (f.value || isSecretField(f)))
    .map((f) => ({ label: f.label || f.name || '이름 없는 항목', value: isSecretField(f) ? '(민감한 입력란이라 표시하지 않음)' : f.value }));
}

function describeAction(tool: ElementTool, input: ToolInput<ElementTool>, element: Inspection['element']): string {
  const name = `"${element.label || element.name || '이름 없는 항목'}"`;
  if (tool === 'set_checked') return `${name} ${(input as ToolInput<'set_checked'>).checked ? '체크하기' : '체크 풀기'}`;
  if (tool === 'select') return `${name}에서 "${(input as ToolInput<'select'>).option}" 고르기`;
  return `${name} 누르기`;
}
