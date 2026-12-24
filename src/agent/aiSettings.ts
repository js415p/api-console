import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { KeyStore } from '../secrets/keyStore.ts';
import { UserError } from '../shared/errors.ts';
import { createAnthropicModel, createAnthropicSearch, DEFAULT_MODEL, verifyAnthropicKey } from './anthropic.ts';
import { createCatalogSearch } from './catalog.ts';
import { createGeminiModel, GEMINI_DEFAULT_MODEL, verifyGeminiKey } from './gemini.ts';
import type { ModelClient } from './model.ts';
import { createOpenAiModel, createOpenAiSearch, OPENAI_DEFAULT_MODEL, verifyOpenAiKey } from './openai.ts';
import type { SearchProvider } from './search.ts';

// 사용자가 자기 AI 키를 등록해 쓴다. 키 원문은 보안 저장소에만 있고, 설정 파일에는 제공사와 모델 이름만 남는다.

export interface ModelChoice { id: string; label: string }

// 가격은 100만 토큰당이며 2026-12-24에 공식 문서에서 확인했다. 달라지면 여기만 고친다.
export interface AiProvider {
  label: string;
  keyPage: string;       // 키를 만드는 공식 페이지
  defaultModel: string;
  /** 고를 수 있는 모델. 도구 호출을 지원하는 것만 넣는다 */
  models: ModelChoice[];
  create(options: { apiKey: string; model: string }): ModelClient;
  /** 이 제공사를 쓸 때 사용자가 꼭 알아야 하는 것 */
  notice?: string;
  /** 같은 키로 쓰는 웹 검색. 쓸 수 없는 제공사는 내장 목록을 쓴다 */
  search(options: { apiKey: string; model: string }): SearchProvider;
  /** 요금 없이 키와 모델 이름이 맞는지 확인한다. 틀리면 예외를 던진다. */
  verify(options: { apiKey: string; model: string }): Promise<void>;
}

const providerIdSchema = z.enum(['anthropic', 'openai', 'gemini']);
export type ProviderId = z.infer<typeof providerIdSchema>;

// 제공사를 추가하려면 ModelClient를 만들어 여기에 넣는다. 키가 나가는 주소는 각 구현이 고정한다.
export type Providers = Partial<Record<ProviderId, AiProvider>>;
export const PROVIDERS: Providers = {
  anthropic: {
    label: 'Anthropic (Claude)', keyPage: 'https://platform.claude.com', defaultModel: DEFAULT_MODEL,
    models: [
      { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6: 균형, 추천 (입력 $2, 출력 $10)' },
      { id: 'claude-opus-5-6', label: 'Claude Opus 5.6: 더 똑똑함 (입력 $4, 출력 $20)' },
      { id: 'claude-fable-5-2', label: 'Claude Fable 5.2: 어려운 작업용 (입력 $8, 출력 $40)' },
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5: 가장 저렴 (입력 $0.1부터, 출력 $0.5부터)' },
    ],
    create: createAnthropicModel, search: createAnthropicSearch, verify: verifyAnthropicKey,
  },
  openai: {
    label: 'OpenAI (GPT)', keyPage: 'https://platform.openai.com/api-keys', defaultModel: OPENAI_DEFAULT_MODEL,
    models: [
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol: 균형, 추천 (입력 $2, 출력 $10)' },
      { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra: 가장 똑똑함 (입력 $8, 출력 $40)' },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna: 가장 저렴 (입력 $0.1, 출력 $0.5)' },
    ],
    create: createOpenAiModel, search: createOpenAiSearch, verify: verifyOpenAiKey,
  },
  gemini: {
    label: 'Google Gemini (무료 등급)', keyPage: 'https://aistudio.google.com/apikey', defaultModel: GEMINI_DEFAULT_MODEL,
    models: [
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite: 하루에 많이 쓸 수 있음, 추천 (무료)' },
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash: 더 똑똑하지만 하루 호출이 적음 (무료)' },
      { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash: 하루 호출이 적음 (무료)' },
    ],
    notice: 'Gemini 무료 등급에 보낸 내용은 Google이 제품 개선에 쓰고, 사람이 읽을 수도 있습니다. 신청 화면에는 이름이나 소속이 보일 수 있으니 이 점이 괜찮을 때만 쓰세요. 결제를 연결한 Google 프로젝트의 키를 넣으면 요금이 나올 수 있습니다.',
    create: createGeminiModel, search: createCatalogSearch, verify: verifyGeminiKey,
  },
};

/** 붙여 넣을 때 함께 딸려 온 따옴표, 변수 이름, 보이지 않는 글자를 뗀다. */
const cleanKey = (raw: string) => raw.replace(/\p{Cf}/gu, '').trim().replace(/^(?:export\s+)?(?:[\p{L}\w ]{1,40}\s*[=:]\s*)?(?:Bearer\s+)?/iu, '').replace(/^["'`“”‘’]+|["'`“”‘’;,]+$/g, '').trim();

/** 키의 앞글자로 제공사를 알아낸다. 모르는 키는 어디에도 보내지 않는다. */
export function providerOf(apiKey: string): ProviderId | null {
  if (apiKey.startsWith('sk-ant-')) return 'anthropic';
  if (apiKey.startsWith('sk-')) return 'openai';
  return /^(AIza|AQ\.)/.test(apiKey) ? 'gemini' : null; // 2026년 5월부터 새 키는 AQ.로 시작한다
}

const settingsSchema = z.object({
  ai: z.object({ provider: providerIdSchema, model: z.string().min(1) }).nullable(),
  consentAt: z.string().nullable().default(null),   // 데이터 전송 안내에 동의한 시각
});
type Settings = z.infer<typeof settingsSchema>;
const refOf = (provider: ProviderId) => `ai-${provider}`;

export interface AiConnection { provider: ProviderId; model: string; source: 'user' | 'env'; client: ModelClient; search: SearchProvider }

export interface AiStatus {
  registered: boolean; label: string; model: string; source: 'user' | 'env' | null;
  providers: { label: string; keyPage: string }[];
  models: ModelChoice[];   // 등록한 키로 고를 수 있는 모델
  notice?: string;
}

export class AiSettings {
  readonly #file: string;
  readonly #keys: KeyStore;
  readonly #env: NodeJS.ProcessEnv;
  readonly #providers: Providers;

  constructor(options: { file: string; keyStore: KeyStore; env?: NodeJS.ProcessEnv; providers?: Providers }) {
    this.#file = options.file;
    this.#keys = options.keyStore;
    this.#env = options.env ?? {};
    this.#providers = options.providers ?? PROVIDERS;
  }

  #load(): Settings {
    if (!fs.existsSync(this.#file)) return { ai: null, consentAt: null };
    try {
      return settingsSchema.parse(JSON.parse(fs.readFileSync(this.#file, 'utf8')));
    } catch {
      return { ai: null, consentAt: null }; // 다시 등록하면 새로 쓴다
    }
  }

  #write(change: Partial<Settings>) {
    const settings = { ...this.#load(), ...change };
    fs.mkdirSync(path.dirname(this.#file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.#file, JSON.stringify(settings, null, 2), { mode: 0o600 });
  }

  /** 확인에 성공한 키만 저장한다. */
  async save(input: { apiKey: string; model?: string | undefined }): Promise<{ model: string }> {
    const apiKey = cleanKey(input.apiKey);
    if (!/^[\x21-\x7e]+$/.test(apiKey)) throw new UserError('키가 비어 있거나 쓸 수 없는 글자가 들어 있습니다. 앞뒤가 잘리지 않게 다시 복사해 주세요.');
    const id = providerOf(apiKey);
    const provider = id && this.#providers[id];
    if (!id) throw new UserError('AI 키의 모양이 아닙니다. Claude 키는 sk-ant-로, OpenAI 키는 sk-로 시작하고, Gemini 키는 AQ.나 AIza로 시작합니다. 키 전체를 복사했는지 확인해 주세요.');
    if (!provider) throw new UserError('체험 모드에서는 이 키를 등록할 수 없습니다. 이 창을 닫고 start.cmd로 연 콘솔에서 등록해 주세요.');
    const before = this.#load().ai;
    // 모델을 비우면 쓰던 모델을 유지하고, 제공사가 바뀌면 그 제공사의 기본 모델을 쓴다.
    const model = input.model?.trim() || (before?.provider === id ? before.model : provider.defaultModel);
    await provider.verify({ apiKey, model });
    await this.#keys.save(refOf(id), apiKey);
    this.#write({ ai: { provider: id, model } });
    if (before && before.provider !== id) await this.#keys.delete(refOf(before.provider)); // 쓰지 않는 키를 남기지 않는다
    return { model };
  }

  /** 등록한 키는 그대로 두고 모델만 바꾼다. 다음 작업부터 쓴다. */
  async changeModel(model: string): Promise<void> {
    const { ai } = this.#load();
    const provider = ai && this.#providers[ai.provider];
    const apiKey = ai && (await this.#keys.read(refOf(ai.provider)));
    if (!provider || !apiKey) throw new UserError('등록한 키가 없습니다. 먼저 AI 키를 등록해 주세요.', 'no_ai_key', 409);
    if (!provider.models.some((m) => m.id === model)) throw new UserError('목록에 있는 모델만 고를 수 있습니다.');
    await provider.verify({ apiKey, model });
    this.#write({ ai: { provider: ai.provider, model } });
  }

  async remove(): Promise<void> {
    const { ai } = this.#load();
    if (ai) await this.#keys.delete(refOf(ai.provider));
    this.#write({ ai: null });
  }

  get consented(): boolean {
    return this.#load().consentAt !== null;
  }

  agree(): void {
    this.#write({ consentAt: new Date().toISOString() });
  }

  /** 화면에 보여줄 상태. 키 원문은 어떤 형태로도 넣지 않는다. */
  async status(): Promise<AiStatus> {
    const now = await this.connect();
    return {
      registered: now !== null, label: (now && this.#providers[now.provider]?.label) ?? '', model: now?.model ?? '', source: now?.source ?? null,
      providers: Object.values(this.#providers).map(({ label, keyPage }) => ({ label, keyPage })),
      ...(now && this.#providers[now.provider]?.notice ? { notice: this.#providers[now.provider]?.notice ?? '' } : {}),
      models: (now && this.#providers[now.provider]?.models) ?? [],
    };
  }

  /** 등록한 키를 먼저 쓴다. .env의 키는 개발할 때만 쓰는 예비 수단이다. 없으면 null */
  async connect(): Promise<AiConnection | null> {
    const { ai } = this.#load();
    const saved = ai && (await this.#keys.read(refOf(ai.provider)));
    if (ai && saved) return this.#make(ai.provider, saved, ai.model, 'user');
    const { AGENT_ANTHROPIC_API_KEY: claude, AGENT_OPENAI_API_KEY: openai, AGENT_GEMINI_API_KEY: gemini, AGENT_MODEL: model } = this.#env;
    if (claude) return this.#make('anthropic', claude, model, 'env');
    // 다른 제공사의 모델 이름이 남아 있으면 쓰지 않는다
    const other = (own: string) => (/^(claude|gpt|gemini)/.exec(model ?? '')?.[1] ?? own) !== own;
    if (openai) return this.#make('openai', openai, other('gpt') ? undefined : model, 'env');
    return gemini ? this.#make('gemini', gemini, other('gemini') ? undefined : model, 'env') : null;
  }

  #make(id: ProviderId, apiKey: string, given: string | undefined, source: 'user' | 'env'): AiConnection | null {
    const provider = this.#providers[id];
    if (!provider) return null;
    const model = given || provider.defaultModel;
    return { provider: id, model, source, client: provider.create({ apiKey, model }), search: provider.search({ apiKey, model }) };
  }
}
