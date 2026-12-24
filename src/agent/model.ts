import { z } from 'zod';

// 모델 제공사와 상관없는 연결 지점.
// 매번 지금까지 한 일의 요약과 최신 화면을 담은 요청 하나를 새로 보낸다. 단계마다 도구와 화면이 바뀌는데,
// 대화를 이어 붙이면서 앞부분을 고치면 이전 응답의 사고 블록이 무효가 되어 요청이 거절될 수 있기 때문이다.

export const modelReplySchema = z.object({
  toolCalls: z.array(z.object({ name: z.string(), input: z.unknown() })),
  text: z.string(),
  refused: z.boolean().optional(),
  usage: z.object({ inputTokens: z.number(), outputTokens: z.number() }),
});
export type ModelReply = z.infer<typeof modelReplySchema>;
export type ToolUse = ModelReply['toolCalls'][number];

export interface ToolSpec { name: string; description: string; inputSchema: Record<string, unknown> }
export interface ModelImage { mediaType: 'image/png'; data: string }
export interface ModelRequest { system: string; prompt: string; tools: ToolSpec[]; image?: ModelImage }

export interface ModelClient {
  next(request: ModelRequest, signal?: AbortSignal): Promise<ModelReply>;
}

/** 잠시 뒤 다시 시도할 만한 오류(429, 5xx, 연결 실패) */
export class ModelUnavailableError extends Error {
  readonly retryAfterMs: number | undefined;
  constructor(retryAfterMs?: number) {
    super('모델 API를 잠시 쓸 수 없습니다.');
    this.retryAfterMs = retryAfterMs;
  }
}

/** 다시 시도해도 소용없는 오류. 문구는 사용자에게 그대로 보인다. */
export class ModelSetupError extends Error {}
