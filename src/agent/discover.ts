import { isSameSite, checkAddress } from '../browser/address.ts';
import { BrowserClosedError, originOf, type BrowserSession, type PageView } from '../browser/session.ts';
import { SecretVault } from '../secrets/vault.ts';
import type { Candidate, Phase } from '../shared/types.ts';
import { failureOf, orAbort, withRetry, type Failure } from './ask.ts';
import { costOnPage } from './cost.ts';
import type { JobLog } from './loop.ts';
import { addUsage, modelReplySchema, type ModelClient, type ToolUse, type Usage } from './model.ts';
import { decide, type ToolCall } from './policy.ts';
import { discoverPrompt, userPrompt } from './prompt.ts';
import { fromWeb, renderPage } from './render.ts';
import { listResults, type SearchProvider } from './search.ts';
import { isBuilt, TOOL_INPUTS, toolSpecs, type ToolInput } from './tools.ts';

export interface DiscoverOptions {
  request: string;
  /** 서비스 이름과 설명 */
  service?: string | undefined;
  browser: BrowserSession; model: ModelClient; search: SearchProvider;
  ask: (question: string) => Promise<string | null>;
  /** 이미 정리한 목표. 있으면 바로 찾기 시작한다 */
  goal?: string | undefined;
  /** 사용자가 후보를 모두 거절해 다시 찾을 때 */
  again?: { reason: string; rejected: readonly string[] } | undefined;
  spent?: { steps: number; usage: Usage } | undefined;
  signal?: AbortSignal; testOrigins?: readonly string[] | undefined;
  maxSteps?: number | undefined; settleMs?: number | undefined; retryMs?: number | undefined;
  onProgress?: (state: { phase: Phase; steps: number; usage: Usage; goal?: string | undefined }) => void;
  log?: (entry: JobLog) => void;
}

interface Spent { steps: number; usage: Usage; goal?: string }
export type DiscoverOutcome = Spent & (({ kind: 'candidates'; candidates: Candidate[] }) | ({ kind: 'ended' } & Failure));

const MAX_SEARCHES = 8;
const NOTHING_OPEN = '(아직 연 페이지가 없습니다)';
export const sameName = (a: string, b: string) => plainName(a) === plainName(b);
const plainName = (s: string) => s.normalize('NFKC').replace(/[\s_-]/g, '').toLowerCase();
const plainUrl = (url: string) => new URL(url).href.replace(/#.*$/, '');

/** 요청을 정리하고 공개 페이지를 읽어 무료 API 후보를 찾는다. 로그인, 입력, 신청은 하지 않는다. */
export async function discover(options: DiscoverOptions): Promise<DiscoverOutcome> {
  return new Finder(options).run();
}

class Finder {
  readonly #o: DiscoverOptions;
  readonly #signal: AbortSignal;
  readonly #vault = new SecretVault();
  readonly #opened = new Map<string, string>();   // 실제로 연 주소와 그 페이지의 글
  readonly #history: string[] = [];
  #phase: Phase;
  #goal: string | undefined;
  #steps: number;
  #usage: Usage;
  #view: PageView | null = null;
  #page = NOTHING_OPEN;
  #searches = 0;

  constructor(options: DiscoverOptions) {
    this.#o = options;
    this.#signal = options.signal ?? new AbortController().signal;
    this.#goal = options.goal;
    this.#phase = options.goal ? 'discover' : 'goal';
    this.#steps = options.spent?.steps ?? 0;
    this.#usage = { ...(options.spent?.usage ?? { inputTokens: 0, outputTokens: 0 }) };
  }

  async run(): Promise<DiscoverOutcome> {
    const { browser } = this.#o;
    browser.signal = this.#signal;
    // 공개 페이지를 읽을 뿐이므로 사이트의 확인창은 모두 거절하고 내용도 쓰지 않는다.
    const reject = (d: { type: string }) => Promise.resolve({ accept: d.type === 'alert' });
    browser.onDialog = reject;
    let result: Candidate[] | Failure;
    try {
      result = await this.#work();
    } catch (error) {
      result = failureOf(error, this.#signal, browser.closed);
    } finally {
      this.#vault.clear();
      browser.forget();
      browser.takeDialogs();
      browser.signal = undefined;
    }
    const spent: Spent = { steps: this.#steps, usage: this.#usage, ...(this.#goal ? { goal: this.#goal } : {}) };
    return Array.isArray(result) ? { kind: 'candidates', candidates: result, ...spent } : { kind: 'ended', ...result, ...spent };
  }

  get #ctx() {
    return { vault: this.#vault, phase: this.#phase };
  }

  #log(event: string, more: Partial<JobLog> = {}) {
    this.#o.log?.({ at: new Date().toISOString(), step: this.#steps, phase: this.#phase, event, ...more });
  }

  #progress() {
    this.#o.onProgress?.({ phase: this.#phase, steps: this.#steps, usage: { ...this.#usage }, goal: this.#goal });
  }

  async #work(): Promise<Candidate[] | Failure> {
    const { request, service, again, model, browser, retryMs, maxSteps = 50 } = this.#o;
    this.#progress();
    let result = '';
    for (let silent = 0; this.#steps < maxSteps; ) {
      this.#signal.throwIfAborted();
      this.#steps++;
      const reply = await withRetry(async () => modelReplySchema.parse(await model.next({
        system: discoverPrompt({ phase: this.#phase, request, service, goal: this.#goal, again }),
        prompt: userPrompt({ history: this.#history, result, page: this.#page, resumed: false }),
        tools: toolSpecs(this.#phase),
      }, this.#signal)), { signal: this.#signal, closed: browser.closed, retryMs, onRetry: (n) => this.#log('모델 재시도', { result: `${n}번째` }) });
      this.#usage = addUsage(this.#usage, reply.usage);
      this.#log('모델 응답', { tokens: reply.usage.inputTokens + reply.usage.outputTokens });
      this.#progress();
      if (reply.refused) return { code: 'blocked', message: '모델이 이 작업을 거절했습니다.' };
      const [use] = reply.toolCalls;
      if (!use) {
        if (++silent >= 3) return { code: 'blocked', message: '에이전트가 다음 동작을 정하지 못했습니다.' };
        result = '도구를 부르지 않았습니다. 도구를 사용해 이어가거나 finish로 끝내세요.';
        continue;
      }
      silent = 0;
      const done = await this.#execute(use);
      if (typeof done !== 'string') return done;
      result = done;
      this.#history.push(`${this.#steps}. ${use.name} ${this.#vault.mask(JSON.stringify(use.input) ?? '').slice(0, 300)} → ${done.split('\n')[0]}`);
    }
    return { code: 'step_limit', message: `${maxSteps}단계 안에 알맞은 API를 찾지 못했습니다. 공식 문서 주소를 알면 직접 적어 주세요.` };
  }

  #policy(call: ToolCall) {
    const { testOrigins } = this.#o;
    return decide({
      phase: this.#phase, screen: 'normal', pageUrl: this.#view?.url ?? 'about:blank', issueSite: null, docOrigins: [], formTouched: false, fields: [], call,
      ...(testOrigins ? { testOrigins } : {}),
    });
  }

  async #execute(use: ToolUse): Promise<string | Candidate[] | Failure> {
    const { name } = use;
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
    const { data } = parsed as { data: unknown }; // 같은 이름의 스키마를 이미 통과했다
    switch (name) {
      case 'open_url': return this.#open((data as ToolInput<'open_url'>).url, { tool: name, url: (data as ToolInput<'open_url'>).url });
      case 'click': return this.#click((data as ToolInput<'click'>).ref);
      case 'search_web': return this.#search((data as ToolInput<'search_web'>).query);
      default: return this.#control(name, data);
    }
  }

  async #control(name: string, data: unknown): Promise<string | Candidate[] | Failure> {
    const call = (name === 'ask_user' ? { tool: name, question: (data as ToolInput<'ask_user'>).question } : { tool: name }) as ToolCall;
    const { verdict, reason } = this.#policy(call);
    this.#log(name, { verdict });
    if (verdict !== 'allow') return `거부됨: ${reason}`;
    switch (name) {
      case 'set_goal': {
        const { goal, assumptions } = data as ToolInput<'set_goal'>;
        this.#goal = assumptions ? `${goal} (가정: ${assumptions})` : goal;
        this.#phase = 'discover';
        this.#progress();
        return '목표를 정했습니다. 공식 문서를 찾으세요.';
      }
      case 'ask_user': {
        const answer = await orAbort(this.#o.ask((data as ToolInput<'ask_user'>).question).catch(() => null), this.#signal, this.#o.browser.closed);
        return answer ? `사용자 답변: ${this.#vault.mask(answer)}` : '답변이 없습니다. 알맞게 가정하고 set_goal의 assumptions에 적으세요.';
      }
      case 'propose_candidates': return this.#propose((data as ToolInput<'propose_candidates'>).candidates);
      case 'finish': {
        const { code, message } = data as ToolInput<'finish'>;
        if (code !== 'no_free_api' && code !== 'blocked') return '거부됨: 이 단계에서는 no_free_api나 blocked로만 끝낼 수 있습니다.';
        return { code, message: this.#vault.mask(message) };
      }
      default: return '이 단계에서 쓸 수 없는 도구입니다.';
    }
  }

  async #search(query: string): Promise<string> {
    const { verdict, reason } = this.#policy({ tool: 'search_web', query });
    this.#log('search_web', { target: fromWeb(query, this.#ctx).slice(0, 200), verdict });
    if (verdict !== 'allow') return `거부됨: ${reason}`;
    if (this.#searches >= MAX_SEARCHES) return `검색은 ${MAX_SEARCHES}번까지만 할 수 있습니다. 찾은 페이지로 판단하세요.`;
    this.#searches++;
    const found = await withRetry(() => this.#o.search.search(query, this.#signal), { signal: this.#signal, closed: this.#o.browser.closed, retryMs: this.#o.retryMs });
    this.#usage = addUsage(this.#usage, { ...found.usage, searches: found.searches });
    this.#progress();
    return `검색했습니다. 후보로 내려면 공식 페이지를 직접 열어 확인하세요.\n<page url="search-results">\n${fromWeb(listResults(found.results), this.#ctx)}\n</page>`;
  }

  async #click(ref: number): Promise<string> {
    const element = this.#view?.elements.find((e) => e.ref === ref);
    if (!element) return `요소 ${ref}번이 최신 화면에 없습니다.`;
    return this.#open(element.href, { tool: 'click', element });
  }

  /** 링크도 누르지 않고 주소로 연다. 그래서 탐색 중에는 화면을 조작하는 일이 없다. */
  async #open(url: string, call: ToolCall): Promise<string> {
    const { browser, settleMs = 500 } = this.#o;
    const { verdict, reason } = this.#policy(call);
    this.#log(call.tool, { target: fromWeb(url, this.#ctx).slice(0, 200), verdict });
    if (verdict !== 'allow') return `거부됨: ${reason}`;
    this.#view = null;
    this.#page = NOTHING_OPEN;
    try {
      await browser.goto(url);
      await browser.settle(settleMs);
      const screen = await browser.screen();
      if (screen !== 'normal') return screen === 'login' ? '로그인이 필요한 페이지라 읽지 않았습니다. 로그인 없이 볼 수 있는 공식 문서를 찾으세요.' : '사람이 직접 해야 하는 화면이라 읽지 않았습니다. 다른 공식 문서를 찾으세요.';
      const view = await browser.read();
      // 다른 곳으로 옮겨졌으면 옮겨진 주소도 같은 규칙으로 확인한다.
      const landed = this.#policy({ tool: 'open_url', url: view.url });
      if (landed.verdict !== 'allow') return `거부됨: ${landed.reason}`;
      if (browser.url !== view.url || (await browser.screen()) !== 'normal') return '읽는 사이 화면이 바뀌었습니다. 다시 여세요.';
      this.#view = view;
      this.#page = renderPage(view, this.#ctx);
      const text = `${view.title}\n${view.text}`;
      this.#opened.set(plainUrl(url), text).set(plainUrl(view.url), text);
      return '열었습니다.';
    } catch (error) {
      if (this.#signal.aborted || error instanceof BrowserClosedError || browser.closed.aborted) throw error;
      return '열지 못했습니다. 다른 페이지를 찾으세요.';
    }
  }

  /** 모델이 낸 후보를 그대로 믿지 않는다. 연 페이지가 근거인지, 무료인지를 코드로 확인한다. */
  #propose(input: ToolInput<'propose_candidates'>['candidates']): string | Candidate[] {
    const { again, testOrigins } = this.#o;
    const kept: Candidate[] = [];
    const dropped: string[] = [];
    const drop = (name: string, why: string) => dropped.push(`${this.#vault.mask(name)}: ${why}`);
    for (const c of input) {
      const urls = [...new Set([c.docsUrl, ...c.evidenceUrls])];
      if (![...urls, c.issueUrl].every((u) => checkAddress(u, { testOrigins }).ok)) { drop(c.name, '열 수 없는 주소입니다.'); continue; }
      if (again?.rejected.some((name) => sameName(name, c.name))) { drop(c.name, '사용자가 이미 거절한 후보입니다.'); continue; }
      const unread = urls.filter((u) => !this.#opened.has(plainUrl(u)));
      if (unread.length) { drop(c.name, `열지 않은 주소는 근거가 될 수 없습니다. 먼저 여세요: ${unread.join(', ')}`); continue; }
      if (!isSameSite(c.issueUrl, c.docsUrl) && !this.#opened.has(plainUrl(c.issueUrl))) { drop(c.name, '발급 사이트가 공식 문서와 다른 기관의 주소입니다. 맞다면 그 페이지를 먼저 여세요.'); continue; }
      if (c.cost === 'paid') { drop(c.name, '무료 API만 추천할 수 있습니다.'); continue; }
      const costs = urls.filter((u) => isSameSite(u, c.docsUrl)).map((u) => costOnPage(this.#opened.get(plainUrl(u)) ?? ''));
      if (costs.includes('paid')) { drop(c.name, '페이지에 유료, 카드 등록, 자동 청구 안내가 있습니다.'); continue; }
      const cost = costs.includes('free') ? 'free' : costs.includes('free_tier_no_card') ? 'free_tier_no_card' : 'unknown';
      const { name, provider, docsUrl, quota, approval, reason, evidenceUrls } = c;
      if (kept.some((k) => sameName(k.name, name))) continue;
      const mask = (s: string) => this.#vault.mask(s);
      kept.push({
        name: mask(name), provider: mask(provider), docsUrl, issueSite: { name: new URL(c.issueUrl).hostname, origins: [originOf(c.issueUrl)] },
        cost, quota: quota && mask(quota), approval, reason: mask(reason), evidenceUrls,
      });
    }
    this.#log('후보 확인', { result: `${kept.length}개 남김, ${dropped.length}개 뺌` });
    if (kept.length) return kept;
    return `제시할 수 있는 후보가 없습니다.\n${dropped.join('\n')}\n다른 후보를 찾거나, 무료 API가 없으면 finish(no_free_api)로 끝내고 대안을 알려 주세요.`;
  }
}
