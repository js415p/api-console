import Anthropic from '@anthropic-ai/sdk';
import { ModelSetupError, ModelUnavailableError, type ModelClient } from './model.ts';

export const DEFAULT_MODEL = 'claude-sonnet-5-5';

export interface AnthropicOptions { apiKey: string; model?: string | undefined; fetch?: typeof fetch }

function connect({ apiKey, fetch }: AnthropicOptions): Anthropic {
  return new Anthropic({
    apiKey,
    // 셸에 있는 Claude Code용 설정(ANTHROPIC_*)이 섞이지 않게 모두 직접 정한다.
    authToken: null,
    baseURL: 'https://api.anthropic.com',
    logLevel: 'off',  // 디버그 로그에는 요청 본문이 들어간다
    maxRetries: 0,    // 재시도는 loop.ts가 세고 기록한다
    timeout: 120_000,
    ...(fetch ? { fetch } : {}),
  });
}

/** 모델 정보를 조회해 키와 모델 이름을 확인한다. 토큰을 쓰지 않는다. */
export async function verifyAnthropicKey(options: AnthropicOptions): Promise<void> {
  try {
    await connect(options).models.retrieve(options.model ?? DEFAULT_MODEL);
  } catch (error) {
    throw toModelError(error);
  }
}

export function createAnthropicModel(options: AnthropicOptions): ModelClient {
  const { model = DEFAULT_MODEL } = options;
  const client = connect(options);

  return {
    async next({ system, prompt, tools, image }, signal) {
      try {
        const reply = await client.messages.create({
          model,
          max_tokens: 16_000, // 사고에 쓰는 토큰도 여기에 들어간다
          system,
          tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema as Anthropic.Tool.InputSchema })),
          // 도구를 강제하면 거절하는 모델이 있어 auto로 두고, 부르지 않은 경우는 loop.ts가 안내한다.
          tool_choice: { type: 'auto', disable_parallel_tool_use: true },
          messages: [{
            role: 'user',
            content: [
              ...(image ? [{ type: 'image' as const, source: { type: 'base64' as const, media_type: image.mediaType, data: image.data } }] : []),
              { type: 'text', text: prompt },
            ],
          }],
        }, signal ? { signal } : {});
        const { usage } = reply;
        return {
          toolCalls: reply.content.flatMap((b) => (b.type === 'tool_use' ? [{ name: b.name, input: b.input }] : [])),
          text: reply.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n'),
          refused: reply.stop_reason === 'refusal',
          usage: {
            inputTokens: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
            outputTokens: usage.output_tokens,
          },
        };
      } catch (error) {
        throw toModelError(error);
      }
    },
  };
}

// 원래 오류에는 요청 내용이 들어 있을 수 있어 넘기지 않는다.
function toModelError(error: unknown): unknown {
  if (error instanceof Anthropic.APIUserAbortError) return new DOMException('중단', 'AbortError');
  if (error instanceof Anthropic.APIConnectionError) return new ModelUnavailableError();
  if (!(error instanceof Anthropic.APIError)) return error;
  const status = error.status as number | undefined;
  if (status === undefined || status === 408 || status === 409 || status === 429 || status >= 500) {
    const after = Number((error.headers as Headers | undefined)?.get('retry-after'));
    return new ModelUnavailableError(after > 0 ? after * 1000 : undefined);
  }
  if (status === 401 || status === 403) return new ModelSetupError('Anthropic API 키가 맞지 않거나 권한이 없습니다. 키를 다시 등록해 주세요.');
  if (status === 402) return new ModelSetupError('Anthropic API 잔액이나 결제 상태를 확인해 주세요.');
  if (status === 404) return new ModelSetupError('이 키로 쓸 수 있는 모델이 아닙니다. 모델 이름을 확인해 주세요.');
  return new ModelSetupError(`모델 API가 요청을 받지 않았습니다. (HTTP ${status}${error.requestID ? `, 요청 번호 ${error.requestID}` : ''})`);
}
