import { z } from 'zod';
import type { Candidate, UserGateway, UserWait } from '../shared/types.ts';
import type { LoginHub } from './loginHub.ts';

interface Pending { answer: (value: unknown) => boolean }

/** 콘솔 화면이 답하는 UserGateway. 대기마다 번호가 있고, 그 번호로 온 첫 답만 쓴다. */
export class ConsoleGateway implements UserGateway {
  readonly #hub: LoginHub;
  readonly #pending = new Map<string, Pending>();

  readonly #window: { show: () => Promise<void>; hide: () => Promise<void> } | undefined;

  constructor(hub: LoginHub, window?: { show: () => Promise<void>; hide: () => Promise<void> }) {
    this.#hub = hub;
    this.#window = window;
  }

  /** stale: 이미 끝났거나 없는 대기, invalid: 대기의 종류와 맞지 않는 답 */
  respond(waitId: string, value: unknown): 'ok' | 'stale' | 'invalid' {
    const pending = this.#pending.get(waitId);
    if (!pending) return 'stale';
    return pending.answer(value) ? 'ok' : 'invalid';
  }

  #wait<T>(id: string, schema: z.ZodType<T>, signal?: AbortSignal, onAbort?: T): Promise<T> {
    return new Promise((resolve) => {
      const finish = (value: T) => {
        this.#pending.delete(id);
        resolve(value);
      };
      this.#pending.set(id, {
        answer: (raw) => {
          const parsed = schema.safeParse(raw);
          if (parsed.success) finish(parsed.data);
          return parsed.success;
        },
      });
      if (onAbort !== undefined) signal?.addEventListener('abort', () => finish(onAbort), { once: true });
    });
  }

  async choose(candidates: Candidate[], id = ''): Promise<Candidate | null> {
    const index = await this.#wait(id, z.number().int().min(0).max(candidates.length - 1).nullable());
    return index === null ? null : candidates[index] ?? null;
  }

  approve(wait: Extract<UserWait, { kind: 'approval' }>, signal?: AbortSignal): Promise<boolean> {
    return this.#wait(wait.id, z.boolean(), signal, false);
  }

  ask(_question: string, id = ''): Promise<string | null> {
    return this.#wait(id, z.string().trim().min(1).max(2000).nullable());
  }

  async handoff(wait: Extract<UserWait, { kind: 'login' | 'takeover' }>, signal?: AbortSignal): Promise<'done' | 'cancelled'> {
    if (wait.kind === 'login') return this.#hub.handoff(wait, signal);
    void this.#window?.show().catch(() => {});
    const answer = await this.#wait(wait.id, z.enum(['done', 'cancelled']), signal, 'done');
    await this.#window?.hide().catch(() => {});
    return answer;
  }

  notify(text: string): void {
    this.#hub.notify(text);
  }
}
