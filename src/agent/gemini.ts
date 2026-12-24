import { z } from 'zod';
import { ModelQuotaError, ModelSetupError, ModelUnavailableError, type ModelClient } from './model.ts';

// Google Gemini API(generateContent). 요청 하나만 쓰므로 SDK 없이 fetch로 부른다.
// Google 검색 도구는 쓰지 않는다. 무료 등급의 최신 모델에서 되지 않고, 결과 링크를 자동으로 여는 것은 약관에 맞지 않을 수 있다.

export const GEMINI_DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const BASE = 'https://generativelanguage.googleapis.com/v1beta/models'; // 키가 나가는 주소. 설정으로 바꿀 수 없다
const TIMEOUT_MS = 180_000;

export interface GeminiOptions { apiKey: string; model?: string | undefined; fetch?: typeof fetch }

const errorSchema = z.object({
  error: z.object({
    message: z.string().catch(''),
    details: z.array(z.looseObject({ reason: z.string().optional(), retryDelay: z.string().optional(), violations: z.array(z.looseObject({ quotaId: z.string().optional() })).optional() })).catch([]),
  }),
});
const responseSchema = z.object({
  candidates: z.array(z.object({
    finishReason: z.string().optional(),
    content: z.object({
      parts: z.array(z.object({ text: z.string().optional(), thought: z.boolean().optional(), functionCall: z.object({ name: z.string(), args: z.unknown() }).optional() })).default([]),
    }).optional(),
  })).default([]),
  promptFeedback: z.object({ blockReason: z.string().optional() }).optional(),
  usageMetadata: z.object({ promptTokenCount: z.number().default(0), candidatesTokenCount: z.number().default(0), thoughtsTokenCount: z.number().default(0) }).optional(),
});
const BLOCKED = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII']);

async function send({ apiKey, model = GEMINI_DEFAULT_MODEL, fetch: call = fetch }: GeminiOptions, method: string, body?: object, signal?: AbortSignal): Promise<unknown> {
  signal?.throwIfAborted();
  const limit = AbortSignal.timeout(TIMEOUT_MS);
  let response: Response;
  let data: unknown;
  try {
    response = await call(`${BASE}/${encodeURIComponent(model)}${method}`, {
      method: body ? 'POST' : 'GET', redirect: 'error', // 다른 주소로 키가 따라가지 않게 한다
      headers: { 'x-goog-api-key': apiKey, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
    const text = await response.text();
    data = response.ok ? JSON.parse(text) : await Promise.resolve().then(() => JSON.parse(text) as unknown).catch(() => null);
  } catch {
    if (signal?.aborted) throw new DOMException('중단', 'AbortError');
    throw new ModelUnavailableError();
  }
  if (response.ok) return data;
  throw toError(response.status, data);
}

// 원래 문구에는 요청 내용이 들어 있을 수 있어 넘기지 않는다.
function toError(status: number, data: unknown): Error {
  const { message = '', details = [] } = errorSchema.safeParse(data).data?.error ?? {};
  if (status === 429) {
    if (/limit: 0\b/.test(message)) return new ModelSetupError('이 모델은 무료 등급에서 쓸 수 없습니다. 설정에서 다른 모델을 골라 주세요.');
    if (details.some((d) => d.violations?.some((v) => /PerDay/i.test(v.quotaId ?? '')))) return new ModelQuotaError();
    const wait = Number.parseFloat(details.find((d) => d.retryDelay)?.retryDelay ?? '');
    return new ModelUnavailableError(wait > 0 ? wait * 1000 : 20_000); // 분당 한도는 1분 안에 풀린다
  }
  if (status === 408 || status >= 500) return new ModelUnavailableError();
  if (status === 401 || details.some((d) => d.reason === 'API_KEY_INVALID')) return new ModelSetupError('Gemini API 키가 맞지 않습니다. Google AI Studio에서 키 전체를 다시 복사해 주세요.');
  if (status === 403) return new ModelSetupError('Google이 이 키의 요청을 허용하지 않았습니다. 키가 차단되지 않았는지, Gemini API를 쓸 수 있는 키인지 확인해 주세요.');
  if (status === 404) return new ModelSetupError('이 키로 쓸 수 있는 모델이 아닙니다. 다른 모델을 골라 주세요.');
  return new ModelSetupError(`모델 API가 요청을 받지 않았습니다. (HTTP ${status})`);
}

/** 모델 정보를 조회해 키와 모델 이름을 확인한다. 토큰을 쓰지 않는다. */
export async function verifyGeminiKey(options: GeminiOptions): Promise<void> {
  await send(options, '');
}

const KEPT = ['type', 'description', 'enum', 'required', 'minItems', 'maxItems'] as const;
type Schema = Record<string, unknown>;

/** Gemini는 JSON 스키마의 일부만 안다. 모르는 항목은 뺀다. 입력은 어차피 zod로 다시 검사한다. */
function simplify(schema: Schema): Schema {
  const out: Schema = {};
  for (const key of KEPT) if (schema[key] !== undefined) out[key] = schema[key];
  if (schema.const !== undefined) out.enum = [schema.const];
  if (schema.properties) out.properties = Object.fromEntries(Object.entries(schema.properties as Record<string, Schema>).map(([name, s]) => [name, simplify(s)]));
  if (schema.items) out.items = simplify(schema.items as Schema);
  if (schema.anyOf) out.anyOf = (schema.anyOf as Schema[]).map(simplify);
  if (schema.additionalProperties && typeof schema.additionalProperties === 'object') out.additionalProperties = simplify(schema.additionalProperties as Schema);
  return out;
}

export function createGeminiModel(options: GeminiOptions): ModelClient {
  return {
    async next({ system, prompt, tools, image }, signal) {
      const reply = responseSchema.parse(await send(options, ':generateContent', {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [...(image ? [{ inlineData: { mimeType: image.mediaType, data: image.data } }] : []), { text: prompt }] }],
        tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: simplify(t.inputSchema) })) }],
        toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
        generationConfig: { maxOutputTokens: 16_000 },
      }, signal));
      const [first] = reply.candidates;
      const parts = first?.content?.parts ?? [];
      const { usageMetadata: used } = reply;
      return {
        toolCalls: parts.flatMap((p) => (p.functionCall ? [{ name: p.functionCall.name, input: p.functionCall.args ?? {} }] : [])),
        text: parts.flatMap((p) => (p.text && !p.thought ? [p.text] : [])).join('\n'),
        refused: reply.promptFeedback?.blockReason !== undefined || BLOCKED.has(first?.finishReason ?? ''),
        usage: { inputTokens: used?.promptTokenCount ?? 0, outputTokens: (used?.candidatesTokenCount ?? 0) + (used?.thoughtsTokenCount ?? 0) },
      };
    },
  };
}
