import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { KeyStore } from '../secrets/keyStore.ts';
import { createAnthropicModel, DEFAULT_MODEL, verifyAnthropicKey } from './anthropic.ts';
import type { ModelClient } from './model.ts';

// 사용자가 자기 AI 키를 등록해 쓴다. 키 원문은 보안 저장소에만 있고, 설정 파일에는 제공사와 모델 이름만 남는다.

export interface AiProvider {
  label: string;
  keyPage: string;       // 키를 만드는 공식 페이지
  defaultModel: string;
  create(options: { apiKey: string; model: string }): ModelClient;
  /** 요금 없이 키와 모델 이름이 맞는지 확인한다. 틀리면 예외를 던진다. */
  verify(options: { apiKey: string; model: string }): Promise<void>;
}

const providerIdSchema = z.enum(['anthropic']);
export type ProviderId = z.infer<typeof providerIdSchema>;

// 제공사를 추가하려면 ModelClient를 만들어 여기에 넣는다. 키가 나가는 주소는 각 구현이 고정한다.
export const PROVIDERS: Record<ProviderId, AiProvider> = {
  anthropic: {
    label: 'Anthropic (Claude)', keyPage: 'https://platform.claude.com', defaultModel: DEFAULT_MODEL,
    create: createAnthropicModel, verify: verifyAnthropicKey,
  },
};

const settingsSchema = z.object({ ai: z.object({ provider: providerIdSchema, model: z.string().min(1) }).nullable() });
const refOf = (provider: ProviderId) => `ai-${provider}`;

export interface AiConnection { provider: ProviderId; model: string; source: 'user' | 'env'; client: ModelClient }

export class AiSettings {
  readonly #file: string;
  readonly #keys: KeyStore;
  readonly #env: NodeJS.ProcessEnv;
  readonly #providers: Record<ProviderId, AiProvider>;

  constructor(options: { file: string; keyStore: KeyStore; env?: NodeJS.ProcessEnv; providers?: Record<ProviderId, AiProvider> }) {
    this.#file = options.file;
    this.#keys = options.keyStore;
    this.#env = options.env ?? {};
    this.#providers = options.providers ?? PROVIDERS;
  }

  #load(): z.infer<typeof settingsSchema> {
    if (!fs.existsSync(this.#file)) return { ai: null };
    try {
      return settingsSchema.parse(JSON.parse(fs.readFileSync(this.#file, 'utf8')));
    } catch {
      return { ai: null }; // 다시 등록하면 새로 쓴다
    }
  }

  #write(settings: z.infer<typeof settingsSchema>) {
    fs.mkdirSync(path.dirname(this.#file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.#file, JSON.stringify(settings, null, 2), { mode: 0o600 });
  }

  /** 확인에 성공한 키만 저장한다. */
  async save(input: { provider: ProviderId; apiKey: string; model?: string | undefined }): Promise<{ model: string }> {
    const apiKey = input.apiKey.trim();
    if (!/^[\x21-\x7e]+$/.test(apiKey)) throw new Error('키가 비어 있거나 쓸 수 없는 글자가 들어 있습니다. 앞뒤가 잘리지 않게 다시 복사해 주세요.');
    const provider = this.#providers[input.provider];
    const model = input.model?.trim() || provider.defaultModel;
    await provider.verify({ apiKey, model });
    await this.#keys.save(refOf(input.provider), apiKey);
    this.#write({ ai: { provider: input.provider, model } });
    return { model };
  }

  async remove(): Promise<void> {
    const { ai } = this.#load();
    if (ai) await this.#keys.delete(refOf(ai.provider));
    this.#write({ ai: null });
  }

  /** 등록한 키를 먼저 쓴다. .env의 키는 개발할 때만 쓰는 예비 수단이다. 없으면 null */
  async connect(): Promise<AiConnection | null> {
    const { ai } = this.#load();
    const saved = ai && (await this.#keys.read(refOf(ai.provider)));
    if (ai && saved) return this.#make(ai.provider, saved, ai.model, 'user');
    const fromEnv = this.#env.AGENT_ANTHROPIC_API_KEY;
    return fromEnv ? this.#make('anthropic', fromEnv, this.#env.AGENT_MODEL || this.#providers.anthropic.defaultModel, 'env') : null;
  }

  #make(provider: ProviderId, apiKey: string, model: string, source: 'user' | 'env'): AiConnection {
    return { provider, model, source, client: this.#providers[provider].create({ apiKey, model }) };
  }
}
