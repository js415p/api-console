import type { Phase } from '../shared/types.ts';

export const TOOL_NAMES = [
  'set_goal', 'search_web', 'open_url', 'click', 'fill', 'select', 'set_checked', 'screenshot',
  'propose_candidates', 'ask_user', 'request_takeover', 'go_retrieve', 'go_apply', 'save_key', 'test_key', 'finish',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

const FORM_TOOLS = [
  'open_url', 'click', 'fill', 'select', 'set_checked', 'screenshot', 'ask_user', 'request_takeover', 'finish',
] as const satisfies readonly ToolName[];

/** docs/AGENT_WORKFLOW.md 1장의 표. compare는 사용자가 고르는 단계라 도구가 없다. */
export const PHASE_TOOLS: Readonly<Record<Phase, readonly ToolName[]>> = {
  goal: ['set_goal', 'ask_user'],
  discover: ['search_web', 'open_url', 'click', 'screenshot', 'propose_candidates', 'finish'],
  compare: [],
  apply: [...FORM_TOOLS, 'go_retrieve'],
  retrieve: [...FORM_TOOLS, 'save_key', 'go_apply'],
  verify: ['open_url', 'test_key', 'finish'],
};
