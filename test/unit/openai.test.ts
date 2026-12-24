import { expect, it } from 'vitest';
import { ModelSetupError, ModelUnavailableError } from '../../src/agent/model.ts';
import { createOpenAiModel, createOpenAiSearch, verifyOpenAiKey } from '../../src/agent/openai.ts';
import { toolSpecs } from '../../src/agent/tools.ts';

const request = { system: '규칙', prompt: '비밀이 될 수 있는 화면 내용', tools: toolSpecs('retrieve') };
interface Sent { url: string; headers: Headers; redirect: string | undefined; body: Record<string, unknown> }
function server(body: unknown, status = 200, headers = {}) {
  const calls: Sent[] = [];
  const fetch = ((url: string, init?: RequestInit) => {
    if (init?.signal?.aborted) return Promise.reject(init.signal.reason as Error);
    calls.push({ url, headers: new Headers(init?.headers), redirect: init?.redirect, body: JSON.parse((init?.body as string | undefined) ?? '{}') as Record<string, unknown> });
    return Promise.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers }));
  }) as typeof globalThis.fetch;
  return { calls, options: { apiKey: 'sk-fake', model: 'some-model', fetch } };
}
const usage = { input_tokens: 12, output_tokens: 3, total_tokens: 15 };
const call = (args: string) => ({ id: 'f', call_id: 'c', type: 'function_call', name: 'save_key', arguments: args, status: 'completed' });
const text = (t: string, annotations: unknown[] = []) => ({ id: 'm', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: t, annotations }] });
const done = (...output: unknown[]) => ({ id: 'r', status: 'completed', error: null, incomplete_details: null, output, usage });

it('정해진 주소로만 보내고, 저장하지 않게 하며, 도구 호출과 토큰을 읽는다', async () => {
  const { calls, options } = server(done({ id: 'x', type: 'reasoning', summary: [] }, text('저장합니다'), call('{"secretRef":"[SECRET_1]"}')));
  const r = await createOpenAiModel(options).next({ ...request, image: { mediaType: 'image/png', data: 'AAAA' } });
  expect(r).toEqual({ toolCalls: [{ name: 'save_key', input: { secretRef: '[SECRET_1]' } }], text: '저장합니다', refused: false, usage: { inputTokens: 12, outputTokens: 3 } });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ url: 'https://api.openai.com/v1/responses', redirect: 'error', body: { model: 'some-model', instructions: '규칙', store: false, parallel_tool_calls: false } });
  expect(calls[0]?.headers.get('authorization')).toBe('Bearer sk-fake');
  const body = calls[0]?.body as { input: { content: unknown[] }[]; tools: Record<string, unknown>[] };
  expect(body.input[0]?.content).toEqual([{ type: 'input_image', image_url: 'data:image/png;base64,AAAA' }, { type: 'input_text', text: request.prompt }]);
  expect(body.tools[0]).toMatchObject({ type: 'function', name: 'open_url', strict: false, parameters: { type: 'object' } });
});

it('거절과 깨진 도구 입력을 구분한다', async () => {
  const next = (body: unknown) => createOpenAiModel(server(body).options).next(request);
  expect(await next(done({ type: 'message', content: [{ type: 'refusal', refusal: '안 됩니다' }] }))).toMatchObject({ refused: true, toolCalls: [] });
  expect(await next(done(call('{"secretRef":')))).toMatchObject({ toolCalls: [{ name: 'save_key', input: null }] });
  expect(await next({ ...done(), status: 'incomplete', incomplete_details: { reason: 'content_filter' } })).toMatchObject({ refused: true });
  await expect(next({ ...done(), status: 'failed', error: { code: 'server_error', message: 'x' } })).rejects.toBeInstanceOf(ModelUnavailableError);
});

it('잔액 부족은 다시 시도하지 않고, 잠깐의 오류만 다시 시도하게 하며, 원래 문구는 넘기지 않는다', async () => {
  const fail = async (status: number, error: object = {}, headers = {}) => {
    const e: unknown = await createOpenAiModel(server({ error: { message: '비밀이 될 수 있는 화면 내용', ...error } }, status, headers).options).next(request).catch((x: unknown) => x);
    expect(String(e)).not.toContain('화면 내용');
    return e;
  };
  expect(await fail(429, { code: 'rate_limit_exceeded' }, { 'retry-after': '3' })).toMatchObject({ retryAfterMs: 3000 });
  for (const e of [{ code: 'credit_balance_exhausted' }, { type: 'insufficient_quota' }]) {
    const error = await fail(429, e);
    expect(error).toBeInstanceOf(ModelSetupError);
    expect(String(error)).toContain('잔액');
  }
  for (const status of [500, 503]) expect(await fail(status)).toBeInstanceOf(ModelUnavailableError);
  for (const status of [400, 401, 403, 404]) expect(await fail(status)).toBeInstanceOf(ModelSetupError);
  await expect(createOpenAiModel(server('<html>').options).next(request)).rejects.toBeInstanceOf(ModelUnavailableError);
});

it('중단 신호를 전달하고, 연결 실패는 다시 시도할 오류로 본다', async () => {
  await expect(createOpenAiModel(server(done()).options).next(request, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
  const broken = (() => Promise.reject(new TypeError('fetch failed'))) as typeof globalThis.fetch;
  await expect(createOpenAiModel({ apiKey: 'sk-fake', fetch: broken }).next(request)).rejects.toBeInstanceOf(ModelUnavailableError);
});

it('키 확인은 토큰을 쓰지 않는 모델 조회로 한다', async () => {
  const ok = server({ id: 'some-model' });
  await verifyOpenAiKey(ok.options);
  expect(ok.calls[0]).toMatchObject({ url: 'https://api.openai.com/v1/models/some-model', body: {} });
  await expect(verifyOpenAiKey(server({ error: {} }, 401).options)).rejects.toThrow('키가 맞지 않');
});

it('웹 검색은 한 번으로 제한하고, 인용한 주소와 문장, 나머지 출처를 읽는다', async () => {
  const line = '대기오염정보는 무료입니다 ';
  const { calls, options } = server(done(
    { type: 'web_search_call', id: 'w', status: 'completed', action: { type: 'search', query: '미세먼지', sources: [{ type: 'url', url: 'https://a.kr/1?utm_source=openai' }, { type: 'url', url: 'https://b.kr/x?id=2&utm_source=openai' }, { type: 'oai-weather' }] } },
    text(`안내\n${line}(a.kr)`, [{ type: 'url_citation', start_index: 3 + line.length, end_index: 3 + line.length + 6, url: 'https://a.kr/1?utm_source=openai', title: '대기오염정보' }]),
  ));
  const r = await createOpenAiSearch(options).search('미세먼지');
  expect(r).toEqual({ results: [{ url: 'https://a.kr/1', title: '대기오염정보', snippet: '대기오염정보는 무료입니다' }, { url: 'https://b.kr/x?id=2', title: 'b.kr', snippet: '' }], usage: { inputTokens: 12, outputTokens: 3 }, searches: 1 });
  expect(calls[0]?.body).toMatchObject({ store: false, max_tool_calls: 1, include: ['web_search_call.action.sources'], tools: [{ type: 'web_search', user_location: { country: 'KR' } }] });
});
