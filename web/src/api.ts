import type { ConnectionView, Job, JobLogLine, Recommendation, RepoChoice, Service } from '../../src/shared/types.ts';

export type { ConnectionView, Job, JobLogLine, Recommendation, RepoChoice, Service };
export interface Settings { ai: { registered: boolean; label: string; model: string; source: 'user' | 'env' | null; providers: { label: string; keyPage: string }[]; models: { id: string; label: string }[]; notice?: string }; consented: boolean; github: boolean; example?: { request: string } }

export class ApiError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

const OFFLINE = '콘솔 서버와 연결이 끊겼습니다. 터미널에서 실행 중인지 확인해 주세요.';

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  } catch {
    throw new ApiError(OFFLINE, 'offline');
  }
  const data: unknown = await response.json().catch(() => null);
  if (response.ok) return data as T;
  const { error, code } = (data ?? {}) as { error?: string; code?: string };
  throw new ApiError(error ?? '접속할 수 없습니다. 터미널에 나온 주소로 다시 열어 주세요.', code ?? 'error');
}

export const api = {
  services: () => call<Service[]>('GET', '/api/services'),
  addService: (repo: string) => call<Service>('POST', '/api/services', { repo }),
  readRepo: (id: string, repo?: string) => call<Service>('POST', `/api/services/${id}/repo`, repo ? { repo } : {}),
  repos: () => call<RepoChoice[]>('GET', '/api/github/repos'),
  connectGithub: (token: string) => call<Settings>('PUT', '/api/settings/github', { token }),
  disconnectGithub: () => call<Settings>('DELETE', '/api/settings/github'),
  editService: (id: string, body: { name: string; description: string }) => call<Service>('PATCH', `/api/services/${id}`, body),
  deleteService: (id: string) => call('DELETE', `/api/services/${id}`),
  connections: (id: string) => call<ConnectionView[]>('GET', `/api/services/${id}/connections`),
  startJob: (id: string, body: { request: string; docsUrl?: string; site?: string }) => call<Job>('POST', `/api/services/${id}/jobs`, body),
  recommendations: (id: string) => call<Recommendation[]>('GET', `/api/services/${id}/recommendations`),
  recommend: (id: string) => call<Recommendation[]>('POST', `/api/services/${id}/recommendations`),
  hideRecommendation: (id: string, name: string) => call<Recommendation[]>('POST', `/api/services/${id}/recommendations/hide`, { name }),
  jobs: () => call<Job[]>('GET', '/api/jobs'),
  job: (id: string) => call<{ job: Job; logs: JobLogLine[] }>('GET', `/api/jobs/${id}`),
  respond: (id: string, waitId: string, value: unknown) => call('POST', `/api/jobs/${id}/respond`, { waitId, value }),
  cancel: (id: string) => call('POST', `/api/jobs/${id}/cancel`),
  resume: (id: string) => call<Job>('POST', `/api/jobs/${id}/resume`),
  openWindow: (id: string) => call('POST', `/api/jobs/${id}/window`),
  test: (id: string) => call<{ verdict: 'ok' | 'pending' | 'failed'; httpStatus: number }>('POST', `/api/connections/${id}/test`),
  reveal: (id: string) => call<{ value: string }>('POST', `/api/connections/${id}/reveal`),
  exportKey: (id: string, path: string, overwrite: boolean) => call<{ result: 'written' | 'unchanged' | 'needs_confirmation'; file: string }>('POST', `/api/connections/${id}/export`, { path, overwrite }),
  disconnect: (id: string) => call('DELETE', `/api/connections/${id}`),
  settings: () => call<Settings>('GET', '/api/settings'),
  consent: () => call<Settings>('POST', '/api/settings/consent'),
  saveAi: (apiKey: string) => call<Settings>('PUT', '/api/settings/ai', { apiKey }),
  saveModel: (model: string) => call<Settings>('PUT', '/api/settings/ai/model', { model }),
  removeAi: () => call<Settings>('DELETE', '/api/settings/ai'),
  logout: () => call('POST', '/api/settings/logout'),
};

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : '알 수 없는 오류입니다.');
