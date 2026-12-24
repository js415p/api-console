import { expect, it } from 'vitest';
import { failureOf } from '../../src/agent/ask.ts';
import { createCatalogSearch, CATALOG } from '../../src/agent/catalog.ts';
import { costOnPage } from '../../src/agent/cost.ts';
import { createGeminiModel, verifyGeminiKey } from '../../src/agent/gemini.ts';
import { ModelQuotaError, ModelSetupError, ModelUnavailableError } from '../../src/agent/model.ts';
import { recommendTools, toolSpecs } from '../../src/agent/tools.ts';
import { checkAddress } from '../../src/browser/address.ts';

const request = { system: '규칙', prompt: '비밀이 될 수 있는 화면 내용', tools: toolSpecs('verify') };
function server(body: unknown, status = 200) {
  const calls: { url: string; headers: Headers; redirect: string | undefined; body: Record<string, unknown> }[] = [];
  const fetch = ((url: string, init?: RequestInit) => {
    if (init?.signal?.aborted) return Promise.reject(init.signal.reason as Error);
    calls.push({ url, headers: new Headers(init?.headers), redirect: init?.redirect, body: JSON.parse((init?.body as string | undefined) ?? '{}') as Record<string, unknown> });
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  }) as typeof globalThis.fetch;
  return { calls, options: { apiKey: 'AQ.fake', model: 'some-model', fetch } };
}
const usageMetadata = { promptTokenCount: 12, candidatesTokenCount: 3, thoughtsTokenCount: 4 };
const reply = (...parts: unknown[]) => ({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }], usageMetadata });

it('키는 헤더로만 정해진 주소에 보내고, 도구 호출과 토큰을 읽는다', async () => {
  const { calls, options } = server(reply({ text: '생각', thought: true }, { text: '엽니다' }, { functionCall: { name: 'open_url', args: { url: 'https://a.kr' } }, thoughtSignature: 'x' }));
  const r = await createGeminiModel(options).next({ ...request, image: { mediaType: 'image/png', data: 'AAAA' } });
  expect(r).toEqual({ toolCalls: [{ name: 'open_url', input: { url: 'https://a.kr' } }], text: '엽니다', refused: false, usage: { inputTokens: 12, outputTokens: 7 } });
  expect(calls[0]).toMatchObject({ url: 'https://generativelanguage.googleapis.com/v1beta/models/some-model:generateContent', redirect: 'error' });
  expect(calls[0]?.headers.get('x-goog-api-key')).toBe('AQ.fake');
  expect(calls[0]?.body).toMatchObject({ systemInstruction: { parts: [{ text: '규칙' }] }, contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/png', data: 'AAAA' } }, { text: request.prompt }] }] });
});

it('모든 도구의 입력 형식을 Gemini가 아는 항목만으로 바꾼다', async () => {
  const { calls, options } = server(reply({ text: 'a' }));
  const tools = [...(['goal', 'discover', 'apply', 'retrieve', 'verify'] as const).flatMap((p) => toolSpecs(p)), ...recommendTools()];
  await createGeminiModel(options).next({ ...request, tools });
  const sent = JSON.stringify(calls[0]?.body.tools);
  expect(sent).not.toMatch(/\$schema|propertyNames|"pattern"|"const"|exclusiveMinimum|maxLength/);
  expect(sent).toContain('"method":{"type":"string","enum":["GET"]}');
  expect(sent).toContain('"required":["goal"]');
});

it('분당 한도는 기다렸다 다시 하고, 하루 한도는 멈춰 두었다 이어서 할 수 있게 한다', async () => {
  const fail = (error: object, status = 429) => createGeminiModel(server({ error: { message: '비밀이 될 수 있는 화면 내용', ...error } }, status).options).next(request).catch((e: unknown) => e);
  const violation = (quotaId: string) => ({ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId }] });
  const retry = { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '31.5s' };
  expect(await fail({ details: [violation('GenerateRequestsPerMinutePerProjectPerModel-FreeTier'), retry] })).toMatchObject({ retryAfterMs: 31_500 });
  const daily = await fail({ details: [violation('GenerateRequestsPerDayPerProjectPerModel-FreeTier'), retry] });
  expect(daily).toBeInstanceOf(ModelQuotaError);
  expect(String(daily)).not.toContain('화면 내용');
  const open = new AbortController().signal;
  expect(failureOf(daily, open, open)).toMatchObject({ status: 'paused', message: expect.stringContaining('오늘') as string });
  expect(await fail({ message: 'Quota exceeded, limit: 0, model: x' })).toBeInstanceOf(ModelSetupError);
  expect(String(await fail({ details: [{ reason: 'API_KEY_INVALID' }] }, 400))).toContain('키가 맞지 않');
  for (const status of [400, 401, 403, 404]) expect(await fail({}, status)).toBeInstanceOf(ModelSetupError);
  for (const status of [500, 503]) expect(await fail({}, status)).toBeInstanceOf(ModelUnavailableError);
});

it('막힌 요청은 거절로 보고, 중단 신호를 전달한다', async () => {
  expect(await createGeminiModel(server({ promptFeedback: { blockReason: 'SAFETY' } }).options).next(request)).toMatchObject({ refused: true, toolCalls: [] });
  expect(await createGeminiModel(server({ candidates: [{ finishReason: 'SAFETY' }] }).options).next(request)).toMatchObject({ refused: true });
  expect(await createGeminiModel(server({ candidates: [{ finishReason: 'MALFORMED_FUNCTION_CALL' }] }).options).next(request)).toMatchObject({ refused: false, toolCalls: [] });
  await expect(createGeminiModel(server(reply()).options).next(request, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
});

it('키 확인은 토큰을 쓰지 않는 모델 조회로 한다', async () => {
  const ok = server({ name: 'models/some-model' });
  await verifyGeminiKey(ok.options);
  expect(ok.calls[0]?.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/some-model');
});

it('내장 목록에서 알맞은 것을 먼저 찾고, 없으면 전체를 보여주며, 검색 요금으로 세지 않는다', async () => {
  const find = async (q: string) => createCatalogSearch().search(q);
  expect((await find('서울 미세먼지 실시간 API')).results[0]?.url).toBe('https://www.data.go.kr/data/15073861/openapi.do');
  expect((await find('버스가 언제 오는지')).results[0]?.title).toContain('버스도착');
  expect((await find('오늘 비 예보')).results[0]?.title).toContain('단기예보');
  const none = await find('zzz');
  expect(none.results).toHaveLength(10);
  expect(none).toMatchObject({ searches: 0, usage: { inputTokens: 0, outputTokens: 0 } });
  expect(new Set(CATALOG.map((c) => c.url)).size).toBe(CATALOG.length);
  for (const c of CATALOG) {
    expect(checkAddress(c.url).ok, c.url).toBe(true);
    expect(costOnPage(c.about), c.title).toBe('free');
  }
});
