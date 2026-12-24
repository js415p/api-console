import { BrowserClosedError } from '../browser/session.ts';
import type { JobStatus, ResultCode } from '../shared/types.ts';
import { ModelQuotaError, ModelSetupError, ModelUnavailableError } from './model.ts';

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 중단하거나 작업용 창이 닫히면 기다리지 않고 바로 끝낸다. */
export function orAbort<T>(work: Promise<T>, signal: AbortSignal, closed?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new DOMException('중단', 'AbortError'));
    const lost = () => reject(new BrowserClosedError());
    if (signal.aborted) return stop();
    if (closed?.aborted) return lost();
    signal.addEventListener('abort', stop, { once: true });
    closed?.addEventListener('abort', lost, { once: true });
    work.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', stop);
      closed?.removeEventListener('abort', lost);
    });
  });
}

/** 모델과 검색 호출. 일시적인 오류는 간격을 늘려 3번까지 다시 시도한다. */
export async function withRetry<T>(call: () => Promise<T>, o: { signal: AbortSignal; closed?: AbortSignal | undefined; retryMs?: number | undefined; onRetry?: (attempt: number) => void }): Promise<T> {
  const { signal, closed, retryMs = 2000 } = o;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await orAbort(Promise.resolve().then(call), signal, closed);
    } catch (error) {
      if (!(error instanceof ModelUnavailableError) || attempt >= 3) throw error;
      o.onRetry?.(attempt + 1);
      await orAbort(sleep(Math.min(Math.max(error.retryAfterMs ?? 0, retryMs * 2 ** attempt), 60_000)), signal, closed);
    }
  }
}

export interface Failure { code: ResultCode; message: string; status?: Extract<JobStatus, 'succeeded' | 'failed' | 'paused' | 'cancelled'> }

/** 오류를 사용자에게 보여줄 결과로 바꾼다. 원래 오류에는 화면 내용이나 입력값이 섞일 수 있어 종류만 남긴다. */
export function failureOf(error: unknown, signal: AbortSignal, closed: AbortSignal): Failure {
  if (signal.aborted) return { code: 'cancelled', message: '작업을 중단했습니다.' };
  if (error instanceof ModelQuotaError) return { code: 'blocked', status: 'paused', message: error.message };
  if (error instanceof ModelSetupError) return { code: 'blocked', message: error.message };
  // 오류의 종류와 상관없이 창이 닫혔으면 그것이 원인이다. 다시 열어 이어갈 수 있다.
  if (error instanceof BrowserClosedError || closed.aborted) return { code: 'blocked', status: 'paused', message: '작업용 Chrome 창이 닫혀 멈췄습니다. 이어서 진행하면 창을 다시 엽니다.' };
  if (error instanceof ModelUnavailableError) return { code: 'internal_error', status: 'paused', message: '모델 API를 쓸 수 없어 일시 중지했습니다. 잠시 뒤 이어서 진행해 주세요.' };
  return { code: 'internal_error', message: `예상하지 못한 오류로 멈췄습니다. (${error instanceof Error ? error.name : 'Error'})` };
}
