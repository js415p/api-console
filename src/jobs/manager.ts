import { randomUUID } from 'node:crypto';
import { runJob, type Checkpoint, type JobOutcome, type RunJobOptions } from '../agent/loop.ts';
import type { ModelClient } from '../agent/model.ts';
import type { BrowserSession } from '../browser/session.ts';
import type { KeyStore } from '../secrets/keyStore.ts';
import type { ApiConnection, Candidate, Job, UserGateway, UserWait } from '../shared/types.ts';
import type { State, Store } from '../store/store.ts';

export interface JobRequest { serviceId: string; request: string; purpose?: string; envName: string; candidate: Candidate }

export interface JobManagerOptions {
  store: Store; keyStore: KeyStore; model: ModelClient; gateway: UserGateway; browser: BrowserSession;
  run?: Partial<Pick<RunJobOptions, 'testOrigins' | 'pollMs' | 'settleMs' | 'retryMs' | 'maxSteps' | 'log'>>;
  onChange?: (job: Job) => void;
}

const unfinished = (job: Job) => job.status === 'running' || job.status === 'waiting_user';

/** 작업용 Chrome 하나를 함께 쓰므로 작업은 한 번에 하나만 실행한다. */
export class JobManager {
  readonly #o: JobManagerOptions;
  readonly #state: State;
  #running: { id: string; stop: AbortController } | null = null;

  constructor(options: JobManagerOptions) {
    this.#o = options;
    this.#state = options.store.load();
  }

  jobs(): Job[] {
    return structuredClone(this.#state.jobs);
  }

  connections(serviceId: string): ApiConnection[] {
    return structuredClone(this.#state.connections.filter((c) => c.serviceId === serviceId));
  }

  async start({ candidate, envName, serviceId, request, purpose }: JobRequest): Promise<Job> {
    this.#assertIdle();
    const connection: ApiConnection = {
      id: randomUUID(), serviceId, name: candidate.name, provider: candidate.provider, docsUrl: candidate.docsUrl,
      issueSite: candidate.issueSite, envName, keyRef: null, status: 'in_progress',
    };
    const job: Job = {
      id: randomUUID(), serviceId, request, phase: 'apply', status: 'running', wait: null, chosen: candidate, connectionId: connection.id,
      envName, ...(purpose ? { purpose } : {}), steps: 0, usage: { inputTokens: 0, outputTokens: 0 },
    };
    this.#state.connections.push(connection);
    this.#state.jobs.push(job);
    return this.#run(job, connection);
  }

  /** 화면을 처음부터 다시 읽고, 필요한 승인도 새로 받는다. */
  async resume(id: string): Promise<Job> {
    this.#assertIdle();
    const job = this.#state.jobs.find((j) => j.id === id);
    const connection = this.#state.connections.find((c) => c.id === job?.connectionId);
    if (!job || !connection || job.status !== 'paused') throw new Error('이어서 진행할 수 있는 작업이 아닙니다.');
    const from: Checkpoint = {
      phase: job.phase, steps: job.steps, usage: job.usage, keyRef: connection.keyRef, returned: job.returnedToApply ?? false,
    };
    delete job.result;
    return this.#run(job, connection, from);
  }

  cancel(id: string): void {
    if (this.#running?.id === id) this.#running.stop.abort();
  }

  #assertIdle() {
    if (this.#running) throw new Error('지금은 한 번에 한 작업만 할 수 있습니다. 진행 중인 작업을 마치거나 중단해 주세요.');
  }

  async #run(job: Job, connection: ApiConnection, from?: Checkpoint): Promise<Job> {
    const { chosen, envName } = job;
    if (!chosen || !envName) throw new Error('작업 정보가 빠져 있어 실행할 수 없습니다.');
    const stop = new AbortController();
    this.#running = { id: job.id, stop };
    try {
      this.#update(job, connection, from ?? null, null);
      const { browser, gateway, model, keyStore, run } = this.#o;
      const outcome = await runJob({
        request: job.request, candidate: chosen, envName, browser, gateway, model, keyStore, signal: stop.signal,
        ...(job.purpose ? { purpose: job.purpose } : {}), ...(from ? { from } : {}), ...run,
        onProgress: (state, wait) => this.#update(job, connection, state, wait),
      });
      this.#finish(job, connection, outcome);
    } finally {
      this.#running = null;
    }
    return structuredClone(job);
  }

  #apply(job: Job, connection: ApiConnection, state: Checkpoint) {
    Object.assign(job, { phase: state.phase, steps: state.steps, usage: state.usage, returnedToApply: state.returned });
    connection.keyRef = state.keyRef;
  }

  #update(job: Job, connection: ApiConnection, state: Checkpoint | null, wait: UserWait | null) {
    if (state) this.#apply(job, connection, state);
    job.status = wait ? 'waiting_user' : 'running';
    job.wait = wait;
    connection.status = wait?.kind === 'login' ? 'needs_login' : wait?.kind === 'approval' ? 'needs_approval' : 'in_progress';
    this.#save(job);
  }

  #finish(job: Job, connection: ApiConnection, outcome: JobOutcome) {
    this.#apply(job, connection, outcome);
    job.status = outcome.status;
    job.wait = null;
    job.result = { code: outcome.code, message: outcome.message };
    delete connection.statusReason;
    if (outcome.code === 'connected') {
      connection.status = 'ok';
      connection.lastTestedAt = new Date().toISOString();
    } else if (outcome.status === 'paused') {
      connection.status = 'in_progress';
      connection.statusReason = outcome.code;
    } else {
      connection.status = connection.keyRef || outcome.status === 'failed' ? 'error' : 'not_issued';
      connection.statusReason = outcome.code === 'key_saved_test_pending' ? 'key_activation_pending' : outcome.code;
    }
    this.#save(job);
  }

  // 승인 대기에는 신청서 내용과 사이트 문구가 들어 있어 파일에 남기지 않는다.
  // 파일에서 끝나지 않은 작업은 언제나 일시 중지다. 그래서 갑자기 꺼져도 다시 켜면 이어서 할 수 있다.
  #save(job: Job) {
    this.#o.store.save({
      connections: this.#state.connections,
      jobs: this.#state.jobs.map((j) => (unfinished(j) ? { ...j, status: 'paused', wait: null } : j)),
    });
    this.#o.onChange?.(structuredClone(job));
  }
}
