import { z } from 'zod';

// 모델 제공사와 상관없는 연결 지점. 실제 SDK 연결은 M3에서 만든다.

export const modelReplySchema = z.object({
  content: z.array(z.union([
    z.object({ type: z.literal('tool_use'), id: z.string(), name: z.string(), input: z.unknown() }),
    z.object({ type: z.literal('text'), text: z.string() }),
    z.looseObject({ type: z.string().refine((t) => t !== 'tool_use' && t !== 'text') }),
  ])),
  usage: z.object({ inputTokens: z.number(), outputTokens: z.number() }),
});
export type ModelReply = z.infer<typeof modelReplySchema>;
export type ReplyBlock = ModelReply['content'][number];
export type ToolUse = Extract<ReplyBlock, { type: 'tool_use' }>;

export type UserBlock = { type: 'text'; text: string } | { type: 'tool_result'; id: string; content: string };
export type Message = { role: 'user'; content: UserBlock[] } | { role: 'assistant'; content: ReplyBlock[] };

export interface ToolSpec { name: string; description: string; inputSchema: Record<string, unknown> }
export interface ModelRequest { system: string; messages: Message[]; tools: ToolSpec[] }

export interface ModelClient {
  next(request: ModelRequest, signal?: AbortSignal): Promise<ModelReply>;
}
