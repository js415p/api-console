import { afterEach, expect, it, vi } from 'vitest';
import { createAnthropicModel, createAnthropicSearch, verifyAnthropicKey } from '../../src/agent/anthropic.ts';
import { ModelSetupError, ModelUnavailableError } from '../../src/agent/model.ts';
import { toolSpecs } from '../../src/agent/tools.ts';

afterEach(() => vi.unstubAllEnvs());

const request = { system: '규칙', prompt: '비밀이 될 수 있는 화면 내용', tools: toolSpecs('retrieve') };
const reply = (body: unknown, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
function setup(respond: () => Response) {
  const calls: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const fetch = ((url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: url instanceof Request ? url.url : url.toString(), headers: new Headers(init?.headers), body: JSON.parse(init?.body as string) as Record<string, unknown> });
    return Promise.resolve(respond());
  }) as typeof globalThis.fetch;
  return { calls, model: createAnthropicModel({ apiKey: 'fake-key', model: 'some-model', fetch }) };
}
const message = {
  id: 'm', type: 'message', role: 'assistant', model: 'some-model', stop_reason: 'tool_use', stop_sequence: null,
  content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: '저장합니다' }, { type: 'tool_use', id: 't', name: 'save_key', input: { secretRef: '[SECRET_1]' } }],
  usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: null, cache_read_input_tokens: 7 },
};

it('요청 하나에 최신 내용만 담아 보내고, 도구 호출과 토큰을 읽는다', async () => {
  // 셸에 Claude Code용 설정이 있어도 쓰지 않는다
  vi.stubEnv('ANTHROPIC_API_KEY', 'other-key');
  vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'other-token');
  vi.stubEnv('ANTHROPIC_BASE_URL', 'https://evil.example');
  const { calls, model } = setup(() => reply(message));
  const result = await model.next({ ...request, image: { mediaType: 'image/png', data: 'AAAA' } });
  expect(result).toEqual({ toolCalls: [{ name: 'save_key', input: { secretRef: '[SECRET_1]' } }], text: '저장합니다', refused: false, usage: { inputTokens: 17, outputTokens: 5 } });
  expect(calls).toHaveLength(1);
  expect(calls[0]?.url).toBe('https://api.anthropic.com/v1/messages');
  // SDK가 어느 헤더에 넣든 우리가 준 키만 나가야 한다
  const sent = JSON.stringify([...(calls[0]?.headers ?? [])]);
  expect(sent).toContain('fake-key');
  expect(sent).not.toMatch(/other-(key|token)/);
  const body = calls[0]?.body as { messages: { content: { type: string }[] }[]; tools: { name: string; input_schema: { type: string } }[] };
  expect(body.messages).toHaveLength(1);
  expect(body.messages[0]?.content.map((c) => c.type)).toEqual(['image', 'text']);
  expect(body.tools.every((t) => t.input_schema.type === 'object')).toBe(true);
});

it('429와 5xx는 다시 시도할 오류로, 나머지는 설명과 함께 돌려주며 요청 내용을 담지 않는다', async () => {
  const fail = async (status: number, headers = {}) => {
    const { calls, model } = setup(() => reply({ type: 'error', error: { type: 'x', message: '비밀이 될 수 있는 화면 내용' } }, status, headers));
    const error: unknown = await model.next(request).catch((e: unknown) => e);
    expect(calls).toHaveLength(1); // SDK가 몰래 재시도하지 않는다
    expect(String(error)).not.toContain('화면 내용');
    return error;
  };
  expect(await fail(429, { 'retry-after': '3' })).toMatchObject({ retryAfterMs: 3000 });
  for (const status of [429, 500, 529]) expect(await fail(status)).toBeInstanceOf(ModelUnavailableError);
  for (const status of [400, 401, 402, 404]) expect(await fail(status)).toBeInstanceOf(ModelSetupError);
});

it('중단 신호를 전달한다', async () => {
  const { model } = setup(() => reply(message));
  await expect(model.next(request, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
});

it('키 확인은 토큰을 쓰지 않는 모델 조회로 한다', async () => {
  const urls: string[] = [];
  const fetchWith = (status: number) => ((url: string | URL | Request) => {
    urls.push(url instanceof Request ? url.url : url.toString());
    return Promise.resolve(reply(status === 200 ? { id: 'some-model', type: 'model' } : { type: 'error', error: { type: 'x', message: 'fake-key' } }, status));
  }) as typeof globalThis.fetch;
  await verifyAnthropicKey({ apiKey: 'fake-key', model: 'some-model', fetch: fetchWith(200) });
  expect(urls).toEqual(['https://api.anthropic.com/v1/models/some-model']);
  for (const status of [401, 404]) {
    const error: unknown = await verifyAnthropicKey({ apiKey: 'fake-key', model: 'some-model', fetch: fetchWith(status) }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ModelSetupError);
    expect(String(error)).not.toContain('fake-key');
  }
});

it('웹 검색 결과에서 주소와 제목, 인용문을 읽고, 멈추면 이어서 요청한다', async () => {
  const bodies: { messages: { role: string; content: unknown }[]; tools: { type: string; max_uses: number }[] }[] = [];
  const found = { type: 'web_search_tool_result', tool_use_id: 's', content: [{ type: 'web_search_result', url: 'https://a.kr/1', title: '대기오염정보', encrypted_content: 'x', page_age: null }, { type: 'web_search_result', url: 'https://b.kr/', title: '블로그', encrypted_content: 'y', page_age: null }] };
  const replies = [
    { ...message, stop_reason: 'pause_turn', content: [{ type: 'server_tool_use', id: 's', name: 'web_search', input: { query: '미세먼지' } }, found], usage: { ...message.usage, server_tool_use: { web_search_requests: 1, web_fetch_requests: 0 } } },
    { ...message, stop_reason: 'end_turn', content: [{ type: 'text', text: '무료입니다', citations: [{ type: 'web_search_result_location', url: 'https://a.kr/1', title: '대기오염정보', encrypted_index: 'z', cited_text: '비용 무료' }] }] },
  ];
  const fetch = ((_: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(init?.body as string) as (typeof bodies)[number]);
    return Promise.resolve(reply(replies.shift()));
  }) as typeof globalThis.fetch;
  const r = await createAnthropicSearch({ apiKey: 'fake-key', model: 'some-model', fetch }).search('미세먼지');
  expect(r.results).toEqual([{ url: 'https://a.kr/1', title: '대기오염정보', snippet: '비용 무료' }, { url: 'https://b.kr/', title: '블로그', snippet: '' }]);
  expect(r).toMatchObject({ searches: 1, usage: { inputTokens: 34, outputTokens: 10 } });
  expect(bodies[0]?.tools).toEqual([expect.objectContaining({ type: 'web_search_20250305', max_uses: 1 })]);
  expect(bodies[1]?.messages[1]).toMatchObject({ role: 'assistant', content: [{ type: 'server_tool_use' }, found] });   // 받은 그대로 돌려준다
});

it('검색 오류는 다시 시도할 수 있는 오류로, 검색이 꺼져 있으면 방법을 알린다', async () => {
  const failing = (body: unknown, status = 200) => createAnthropicSearch({ apiKey: 'fake-key', fetch: (() => Promise.resolve(reply(body, status))) }).search('a');
  const error = (code: string) => ({ ...message, stop_reason: 'end_turn', content: [{ type: 'web_search_tool_result', tool_use_id: 's', content: { type: 'web_search_tool_result_error', error_code: code } }] });
  await expect(failing(error('unavailable'))).rejects.toBeInstanceOf(ModelUnavailableError);
  expect((await failing(error('query_too_long'))).results).toEqual([]);
  await expect(failing({ type: 'error', error: { type: 'invalid_request_error', message: 'Web search is not enabled for this organization' } }, 400)).rejects.toThrow('웹 검색이 꺼져');
});
