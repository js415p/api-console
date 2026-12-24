import { randomUUID } from 'node:crypto';
import { runJob, type Checkpoint, type JobLog, type JobOutcome, type RunJobOptions } from '../agent/loop.ts';
import { describeRepo } from '../agent/describe.ts';
import { discover, sameName } from '../agent/discover.ts';
import type { ModelClient } from '../agent/model.ts';
import { decide } from '../agent/policy.ts';
import { parseRepo, type Github } from '../agent/github.ts';
import { recommend } from '../agent/recommend.ts';
import type { SearchProvider } from '../agent/search.ts';
import { callOnce, judge, type TestVerdict } from '../agent/testCall.ts';
import type { BrowserSession } from '../browser/session.ts';
import { exportToEnv, type ExportResult } from '../secrets/envFile.ts';
import type { KeyStore } from '../secrets/keyStore.ts';
import { UserError } from '../shared/errors.ts';
import type { ApiConnection, Candidate, Job, Recommendation, Service, UserGateway, UserWait } from '../shared/types.ts';
import type { State, Store } from '../store/store.ts';
import { defaultEnvName } from './candidate.ts';

export interface JobRequest {
  serviceId: string; request: string; purpose?: string; envName?: string;
  /** 사용자가 문서 주소를 적었을 때. 없으면 에이전트가 찾는다 */
  candidate?: Candidate;
  /** 시작하기 전에 발급 사이트를 보여주고 확정받는다 */
  confirmSite?: boolean;
  /** 테스트 호출까지 한다는 것을 알리고 시작했다 */
  testCallAgreed?: boolean;
}

type Lazy<T extends object> = T | (() => Promise<T>);
const ready = <T extends object>(value: Lazy<T>): Promise<T> => (typeof value === 'function' ? value() : Promise.resolve(value));

export interface JobManagerOptions {
  store: Store; keyStore: KeyStore; gateway: UserGateway;
  model: Lazy<ModelClient>; search?: Lazy<SearchProvider>; browser: Lazy<BrowserSession>;
  github?: Github;
  run?: Partial<Pick<RunJobOptions, 'testOrigins' | 'pollMs' | 'settleMs' | 'retryMs' | 'maxSteps' | 'panel' | 'log'>>;
  onChange?: (job: Job) => void;
  onLog?: (jobId: string, line: JobLog) => void;
}

const MAX_LOG = 500;
const unfinished = (job: Job) => job.status === 'running' || job.status === 'waiting_user';
const rejected = (signal: AbortSignal, message: string) =>
  signal.aborted ? { status: 'cancelled' as const, code: 'cancelled' as const, message: '사용자가 중단했습니다.' } : { status: 'failed' as const, code: 'user_rejected' as const, message };
const notFound = (what: string) => new UserError(`${what}을(를) 찾을 수 없습니다.`, 'not_found', 404);

/** 작업용 Chrome 하나를 함께 쓰므로 작업은 한 번에 하나만 실행한다. 서비스와 연결도 여기서 관리한다. */
export class JobManager {
  readonly #o: JobManagerOptions;
  readonly #state: State;
  readonly #logs = new Map<string, JobLog[]>();   // 가린 기록. 메모리에만 둔다
  readonly #recommended = new Map<string, { items: Recommendation[]; hidden: string[] }>();   // 메모리에만 둔다
  #running: { id: string; stop: AbortController; done: Promise<Job> } | null = null;

  constructor(options: JobManagerOptions) {
    this.#o = options;
    this.#state = options.store.load();
  }

  // ── 서비스 ──────────────────────────────────────────────

  services(): Service[] {
    return structuredClone(this.#state.services);
  }

  addService(input: { name: string; description: string }): Service {
    const service: Service = { id: randomUUID(), ...input, plan: 'free', createdAt: new Date().toISOString() };
    this.#state.services.push(service);
    this.#write();
    return structuredClone(service);
  }

  updateService(id: string, change: { name?: string | undefined; description?: string | undefined }): Service {
    const service = this.#service(id);
    if (change.name !== undefined) service.name = change.name;
    if (change.description !== undefined) service.description = change.description;
    this.#write();
    return structuredClone(service);
  }

  /** 저장소를 읽어 서비스를 만든다. AI를 쓸 수 없으면 GitHub 소개나 README의 첫 문단을 쓴다. */
  async addFromRepo(raw: string, useAi: boolean): Promise<Service> {
    const { repo, summary } = await this.#readRepo(raw, useAi);
    const service: Service = { id: randomUUID(), ...summary, repo, plan: 'free', createdAt: new Date().toISOString() };
    this.#state.services.push(service);
    this.#write();
    return structuredClone(service);
  }

  /** 저장소를 (다시) 읽어 설명을 바꾼다. 사용자가 알고 있는 이름은 그대로 둔다. */
  async readService(id: string, raw: string | undefined, useAi: boolean): Promise<Service> {
    const from = raw ?? this.#service(id).repo?.fullName;
    if (!from) throw new UserError('연결한 저장소가 없습니다.', 'no_repo', 409);
    const { repo, summary } = await this.#readRepo(from, useAi, id);
    const service = this.#service(id); // 읽는 동안 삭제됐을 수 있다
    service.repo = repo;
    if (summary.description) service.description = summary.description;
    this.#write();
    return structuredClone(service);
  }

  async #readRepo(raw: string, useAi: boolean, own?: string) {
    const { github, run } = this.#o;
    if (!github) throw new UserError('GitHub를 쓸 수 없습니다.', 'no_github', 409);
    const content = await github.read(parseRepo(raw));
    const other = this.#state.services.find((s) => s.id !== own && s.repo?.fullName.toLowerCase() === content.fullName.toLowerCase());
    if (other) throw new UserError(`이미 "${other.name}" 서비스에 연결한 저장소입니다.`, 'repo_used', 409);
    const summary = await describeRepo(content, useAi ? await ready(this.#o.model) : null, run?.retryMs).catch((error: unknown) => {
      throw error instanceof UserError ? error : new UserError('저장소 내용을 정리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.', 'unavailable', 502);
    });
    return { summary, repo: { fullName: content.fullName, private: content.private, readAt: new Date().toISOString() } };
  }

  /** 서비스에 붙은 키도 보안 저장소에서 함께 지운다. */
  async deleteService(id: string): Promise<void> {
    this.#service(id);
    if (this.#state.jobs.some((j) => j.serviceId === id && j.id === this.#running?.id)) {
      throw new UserError('이 서비스의 작업이 진행 중입니다. 작업을 마치거나 중단한 뒤 삭제해 주세요.', 'busy', 409);
    }
    for (const c of this.#state.connections.filter((x) => x.serviceId === id)) if (c.keyRef) await this.#o.keyStore.delete(c.keyRef);
    this.#state.connections = this.#state.connections.filter((c) => c.serviceId !== id);
    this.#state.jobs = this.#state.jobs.filter((j) => j.serviceId !== id);
    this.#state.services = this.#state.services.filter((s) => s.id !== id);
    this.#recommended.delete(id);
    this.#write();
  }

  #service(id: string): Service {
    const found = this.#state.services.find((s) => s.id === id);
    if (!found) throw notFound('서비스');
    return found;
  }

  // ── 연결 ────────────────────────────────────────────────

  connections(serviceId: string): ApiConnection[] {
    return structuredClone(this.#state.connections.filter((c) => c.serviceId === serviceId));
  }

  #connection(id: string): ApiConnection {
    const found = this.#state.connections.find((c) => c.id === id);
    if (!found) throw notFound('연결');
    return found;
  }

  /** 키 원문. 사용자가 직접 요청했을 때만 부른다. */
  async key(connectionId: string): Promise<string> {
    const { keyRef } = this.#connection(connectionId);
    const value = keyRef && (await this.#o.keyStore.read(keyRef));
    if (!value) throw new UserError('저장된 키가 없습니다.', 'no_key', 404);
    return value;
  }

  /** 작업 중에 사용자가 승인했던 주소로 한 번 더 호출해 본다. */
  async retest(connectionId: string): Promise<{ verdict: TestVerdict; httpStatus: number }> {
    const connection = this.#connection(connectionId);
    const { test, issueSite } = connection;
    if (!test) throw new UserError('테스트할 주소를 모릅니다. 작업에서 테스트 호출까지 진행하지 못한 연결입니다.', 'no_test');
    const key = await this.key(connectionId);
    const url = new URL(test.url);
    const { testOrigins } = this.#o.run ?? {};
    const decision = decide({
      phase: 'verify', screen: 'normal', pageUrl: connection.docsUrl, issueSite, docOrigins: [], fields: [], formTouched: true, docHosts: new Set([url.host]), approvedCalls: new Set([url.origin]),
      ...(testOrigins ? { testOrigins } : {}), call: { tool: 'test_key', url: test.url, headers: test.headers },
    });
    if (decision.verdict !== 'allow') throw new UserError(decision.reason, 'denied', 403);
    const response = await callOnce(test, key, { testOrigins }).catch(() => {
      throw new UserError('API에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.', 'network', 502);
    });
    const verdict = judge(response);
    connection.lastTestedAt = new Date().toISOString();
    connection.status = verdict === 'ok' ? 'ok' : 'error';
    if (verdict === 'ok') delete connection.statusReason;
    else connection.statusReason = verdict === 'pending' ? 'key_activation_pending' : 'test_failed';
    this.#write();
    return { verdict, httpStatus: response.status };
  }

  async exportKey(connectionId: string, file: string, overwrite: boolean): Promise<ExportResult> {
    return exportToEnv({ file, name: this.#connection(connectionId).envName, value: await this.key(connectionId), overwrite });
  }

  async disconnect(connectionId: string): Promise<void> {
    const { keyRef } = this.#connection(connectionId);
    if (this.#state.jobs.some((j) => j.connectionId === connectionId && j.id === this.#running?.id)) throw new UserError('작업이 진행 중인 연결입니다. 먼저 작업을 중단해 주세요.', 'busy', 409);
    if (keyRef) await this.#o.keyStore.delete(keyRef);
    this.#state.connections = this.#state.connections.filter((c) => c.id !== connectionId);
    this.#write();
  }

  // ── 추천 ────────────────────────────────────────────────

  /** 이미 연결한 API는 연결한 뒤에도 보이지 않는다. */
  recommendations(serviceId: string): Recommendation[] {
    this.#service(serviceId);
    const connected = this.#names(serviceId);
    return structuredClone(this.#recommended.get(serviceId)?.items ?? []).filter((r) => !connected.some((name) => sameName(name, r.name)));
  }

  /** 서비스 설명과 연결된 API 이름만 모델에 보낸다. 작업을 만들지 않는다. */
  async recommend(serviceId: string): Promise<Recommendation[]> {
    const service = this.#service(serviceId);
    if (!service.description.trim()) throw new UserError('무엇을 만들고 있는지 서비스 설명을 먼저 적어 주세요.', 'no_description');
    if (this.#recommending.has(serviceId)) throw new UserError('이미 추천을 찾고 있습니다.', 'busy', 409);
    this.#recommending.add(serviceId);
    try {
      const [model, search] = [await ready(this.#o.model), await this.#search()];
      const hidden = this.#recommended.get(serviceId)?.hidden ?? [];
      const { items } = await recommend({ service, exclude: [...this.#names(serviceId), ...hidden], model, search, retryMs: this.#o.run?.retryMs }).catch((error: unknown) => {
        throw error instanceof UserError ? error : new UserError('추천을 가져오지 못했습니다. 잠시 뒤 다시 시도해 주세요.', 'unavailable', 502);
      });
      // 기다리는 사이 숨긴 것이 있을 수 있어 다시 읽는다
      const now = this.#recommended.get(serviceId)?.hidden ?? [];
      this.#recommended.set(serviceId, { items: items.filter((i) => !now.some((n) => sameName(n, i.name))), hidden: now });
      return this.recommendations(serviceId);
    } finally {
      this.#recommending.delete(serviceId);
    }
  }
  readonly #recommending = new Set<string>();

  hideRecommendation(serviceId: string, name: string): Recommendation[] {
    const { items, hidden } = this.#recommended.get(serviceId) ?? { items: [], hidden: [] };
    this.#recommended.set(serviceId, { items: items.filter((i) => i.name !== name), hidden: [...hidden, name].slice(-30) });
    return this.recommendations(serviceId);
  }

  #names(serviceId: string): string[] {
    return this.#state.connections.filter((c) => c.serviceId === serviceId).map((c) => c.name);
  }

  async #search(): Promise<SearchProvider> {
    if (!this.#o.search) throw new UserError('웹 검색을 쓸 수 없습니다. 공식 문서 주소를 적어 주세요.', 'no_search', 409);
    return ready(this.#o.search);
  }

  // ── 작업 ────────────────────────────────────────────────

  jobs(): Job[] {
    return structuredClone(this.#state.jobs);
  }

  logs(jobId: string): JobLog[] {
    return [...(this.#logs.get(jobId) ?? [])];
  }

  get busy(): boolean {
    return this.#running !== null;
  }

  /** 작업을 시작하고 바로 돌려준다. 끝은 done으로 기다린다. 후보가 없으면 찾기부터 한다. */
  launch({ candidate, envName, serviceId, request, purpose, confirmSite, testCallAgreed }: JobRequest): { job: Job; done: Promise<Job> } {
    this.#assertIdle();
    const job: Job = {
      id: randomUUID(), serviceId, request, phase: !candidate ? 'goal' : confirmSite ? 'compare' : 'apply', status: 'running', wait: null,
      ...(envName ? { envName } : {}), ...(purpose ? { purpose } : {}), ...(testCallAgreed ? { testCallAgreed } : {}), steps: 0, usage: { inputTokens: 0, outputTokens: 0 },
    };
    this.#state.jobs.push(job);
    if (candidate) this.#choose(job, candidate);
    return this.#begin(job);
  }

  /** 후보가 정해지면 연결을 만든다. */
  #choose(job: Job, candidate: Candidate) {
    job.chosen = candidate;
    job.envName ??= defaultEnvName(candidate.docsUrl);
    const connection: ApiConnection = {
      id: randomUUID(), serviceId: job.serviceId, name: candidate.name, provider: candidate.provider, docsUrl: candidate.docsUrl,
      issueSite: candidate.issueSite, envName: job.envName, keyRef: null, status: 'in_progress',
    };
    this.#state.connections.push(connection);
    job.connectionId = connection.id;
    delete job.candidates;
  }

  #connectionOf(job: Job): ApiConnection | undefined {
    return this.#state.connections.find((c) => c.id === job.connectionId);
  }

  start(request: JobRequest): Promise<Job> {
    return Promise.resolve().then(() => this.launch(request).done);
  }

  /** 화면을 처음부터 다시 읽고, 필요한 승인도 새로 받는다. */
  relaunch(id: string): { job: Job; done: Promise<Job> } {
    this.#assertIdle();
    const job = this.#state.jobs.find((j) => j.id === id);
    const connection = job && this.#connectionOf(job);
    // 후보를 고른 뒤라면 연결이 남아 있어야 한다. 사용자가 연결을 지웠으면 이어서 할 수 없다.
    if (!job || job.status !== 'paused' || (job.chosen && !connection)) throw new UserError('이어서 진행할 수 있는 작업이 아닙니다.', 'not_paused', 409);
    const from: Checkpoint | undefined = !connection || job.phase === 'compare' ? undefined : {
      phase: job.phase, steps: job.steps, usage: job.usage, keyRef: connection.keyRef, returned: job.returnedToApply ?? false,
    };
    delete job.result;
    return this.#begin(job, from);
  }

  resume(id: string): Promise<Job> {
    return Promise.resolve().then(() => this.relaunch(id).done);
  }

  cancel(id: string): void {
    if (this.#running?.id === id) this.#running.stop.abort();
  }

  /** 서버를 끌 때. 실행 중이던 작업은 파일에 일시 중지로 남아 있다. */
  async shutdown(): Promise<void> {
    const running = this.#running;
    if (!running) return;
    this.#closing = true;
    running.stop.abort();
    await running.done.catch(() => {});
  }
  #closing = false;

  #assertIdle() {
    if (this.#running) throw new UserError('지금은 한 번에 한 작업만 할 수 있습니다. 진행 중인 작업을 마치거나 중단해 주세요.', 'busy', 409);
  }

  #begin(job: Job, from?: Checkpoint): { job: Job; done: Promise<Job> } {
    const stop = new AbortController();
    this.#logs.set(job.id, this.#logs.get(job.id) ?? []);
    const done = this.#run(job, stop.signal, from).finally(() => {
      this.#running = null;
      this.#o.onChange?.(structuredClone(job));
    });
    this.#running = { id: job.id, stop, done };
    return { job: structuredClone(job), done };
  }

  async #run(job: Job, signal: AbortSignal, from?: Checkpoint): Promise<Job> {
    const { gateway, keyStore, run } = this.#o;
    this.#update(job, from ?? null, null);
    try {
      const chosen = job.chosen;
      if (!chosen) {
        const failed = await this.#find(job, signal);
        if (failed) return this.#end(job, { ...this.#unchanged(job), ...failed });
      } else if (job.phase === 'compare') {
        const picked = await this.#pick(job, [chosen], signal);
        if (!picked) return this.#end(job, { ...this.#unchanged(job), ...rejected(signal, '발급 사이트를 확정하지 않아 시작하지 않았습니다.') });
        job.phase = 'apply';
        job.testCallAgreed = true;
        this.#update(job, null, null);
      }
      const { chosen: candidate, envName } = job;
      if (!candidate || !envName) throw new UserError('작업 정보가 빠져 있어 실행할 수 없습니다.');
      const [model, browser] = [await ready(this.#o.model), await ready(this.#o.browser)];
      return this.#end(job, await runJob({
        request: job.request, candidate, envName, browser, gateway, model, keyStore, signal,
        ...(job.purpose ? { purpose: job.purpose } : {}), ...(from ? { from } : { spent: { steps: job.steps, usage: job.usage } }), testCallAgreed: job.testCallAgreed === true, ...run,
        log: (line) => this.#log(job.id, line),
        onProgress: (state, wait) => this.#update(job, state, wait),
      }));
    } catch (error) {
      // 브라우저나 모델을 준비하지 못했다. 고친 뒤 이어서 할 수 있게 일시 중지로 둔다.
      return this.#end(job, { ...this.#unchanged(job), status: 'paused', code: 'internal_error', message: error instanceof UserError ? error.message : '작업을 시작하지 못했습니다.' });
    }
  }

  /** 찾기 → 고르기. 모두 거절하면 이유를 듣고 한 번 더 찾는다. 고르지 못했으면 끝난 이유를 돌려준다. */
  async #find(job: Job, signal: AbortSignal): Promise<Pick<JobOutcome, 'status' | 'code' | 'message'> | null> {
    const { run } = this.#o;
    let again: { reason: string; rejected: string[] } | undefined = job.rejected && { reason: '(이유를 적지 않음)', rejected: job.rejected };
    for (;;) {
      if (!job.candidates?.length) {
        const [model, browser, search] = [await ready(this.#o.model), await ready(this.#o.browser), await this.#search()];
        if (job.phase === 'compare') job.phase = 'discover';
        const { testOrigins, maxSteps, settleMs, retryMs } = run ?? {};
        const found = await discover({
          request: job.request, service: job.purpose, goal: job.goal, again, browser, model, search, signal,
          spent: { steps: job.steps, usage: job.usage }, testOrigins, maxSteps, settleMs, retryMs,
          ask: (question) => this.#ask(job, question, signal),
          log: (line) => this.#log(job.id, line),
          onProgress: ({ phase, steps, usage, goal }) => {
            Object.assign(job, { phase, steps, usage, ...(goal ? { goal } : {}) });
            this.#update(job, null, null);
          },
        });
        Object.assign(job, { steps: found.steps, usage: found.usage, ...(found.goal ? { goal: found.goal } : {}) });
        if (found.kind === 'ended') return { code: found.code, message: found.message, status: found.status ?? (found.code === 'cancelled' ? 'cancelled' : 'failed') };
        job.candidates = found.candidates;
      }
      job.phase = 'compare';
      const candidates = job.candidates;
      const picked = await this.#pick(job, candidates, signal, { canRetry: !job.rejected, ...(job.goal ? { goal: job.goal } : {}) });
      if (picked) {
        this.#choose(job, picked);
        job.phase = 'apply';
        job.testCallAgreed = true; // 고르는 화면에서 발급 사이트와 테스트 호출을 함께 알렸다
        this.#update(job, null, null);
        return null;
      }
      if (signal.aborted || job.rejected) return rejected(signal, '후보를 고르지 않아 끝냈습니다. 요청을 더 자세히 적거나 공식 문서 주소를 직접 적어 주세요.');
      job.rejected = candidates.map((c) => c.name);
      delete job.candidates;
      const reason = await this.#ask(job, '어떤 점이 맞지 않았나요? 알려 주시면 한 번 더 찾습니다.', signal);
      if (reason === null) return rejected(signal, '후보를 고르지 않아 끝냈습니다.');
      again = { reason, rejected: job.rejected };
    }
  }

  async #pick(job: Job, candidates: Candidate[], signal: AbortSignal, more: { canRetry?: boolean; goal?: string } = {}): Promise<Candidate | null> {
    const wait: UserWait = { kind: 'choice', id: randomUUID(), candidates, ...more };
    this.#update(job, null, wait);
    return this.#untilStopped(this.#o.gateway.choose(candidates, wait.id), signal);
  }

  async #ask(job: Job, question: string, signal: AbortSignal): Promise<string | null> {
    const id = randomUUID();
    this.#update(job, null, { kind: 'question', id, question });
    const answer = await this.#untilStopped(this.#o.gateway.ask(question, id), signal);
    this.#update(job, null, null);
    return answer;
  }

  #untilStopped<T>(answer: Promise<T | null>, signal: AbortSignal): Promise<T | null> {
    if (signal.aborted) return Promise.resolve(null);
    const stopped = new Promise<null>((resolve) => signal.addEventListener('abort', () => resolve(null), { once: true }));
    return Promise.race([answer.catch(() => null), stopped]);
  }

  #unchanged(job: Job) {
    return { phase: job.phase, steps: job.steps, usage: job.usage, keyRef: null, returned: job.returnedToApply ?? false, test: null };
  }

  #log(jobId: string, line: JobLog) {
    const list = this.#logs.get(jobId) ?? [];
    list.push(line);
    if (list.length > MAX_LOG) list.shift();
    this.#o.run?.log?.(line);
    this.#o.onLog?.(jobId, line);
  }

  #apply(job: Job, state: Checkpoint) {
    Object.assign(job, { phase: state.phase, steps: state.steps, usage: state.usage, returnedToApply: state.returned });
    const connection = this.#connectionOf(job);
    if (connection) connection.keyRef = state.keyRef ?? connection.keyRef;
  }

  #update(job: Job, state: Checkpoint | null, wait: UserWait | null) {
    if (state) this.#apply(job, state);
    job.status = wait ? 'waiting_user' : 'running';
    job.wait = wait;
    const connection = this.#connectionOf(job);
    if (connection) {
      connection.status = wait?.kind === 'login' ? 'needs_login' : wait?.kind === 'approval' ? 'needs_approval' : 'in_progress';
      delete connection.statusReason;
    }
    this.#save(job);
  }

  #end(job: Job, outcome: JobOutcome): Job {
    if (this.#closing) return structuredClone(job); // 파일에는 이미 일시 중지로 적혀 있다
    this.#apply(job, outcome);
    job.status = outcome.status;
    job.wait = null;
    job.result = { code: outcome.code, message: outcome.message };
    const connection = this.#connectionOf(job);
    if (!connection) {
      this.#save(job);
      return structuredClone(job);
    }
    if (outcome.test) connection.test = outcome.test;
    delete connection.statusReason;
    if (outcome.code === 'connected') {
      connection.status = 'ok';
      connection.lastTestedAt = new Date().toISOString();
    } else if (outcome.status === 'paused') {
      connection.status = 'in_progress';
      connection.statusReason = outcome.code;
    } else if (connection.keyRef) {
      connection.status = 'error';
      connection.statusReason = outcome.code === 'key_saved_test_pending' ? 'key_activation_pending' : outcome.code;
    } else {
      // 키를 받지 못했으면 연결로 남기지 않는다. 무슨 일이 있었는지는 작업 기록에 있다.
      this.#state.connections = this.#state.connections.filter((c) => c !== connection);
      delete job.connectionId;
    }
    this.#save(job);
    return structuredClone(job);
  }

  #save(job: Job) {
    this.#write();
    this.#o.onChange?.(structuredClone(job));
  }

  // 승인 대기에는 신청서 내용과 사이트 문구가 들어 있어 파일에 남기지 않는다.
  // 파일에서 끝나지 않은 작업은 언제나 일시 중지다. 그래서 갑자기 꺼져도 다시 켜면 이어서 할 수 있다.
  #write() {
    this.#o.store.save({
      services: this.#state.services,
      connections: this.#state.connections.map((c) => (['needs_login', 'needs_approval'].includes(c.status) ? { ...c, status: 'in_progress' } : c)),
      jobs: this.#state.jobs.map((j) => (unfinished(j) ? { ...j, status: 'paused', wait: null } : j)),
    });
  }
}
