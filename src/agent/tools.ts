import { z } from 'zod';
import { envNameSchema, httpUrlSchema, testRequestSchema } from '../shared/schemas.ts';
import type { Phase } from '../shared/types.ts';
import type { ToolSpec } from './model.ts';
import { PHASE_TOOLS } from './phases.ts';

const ref = z.number().int().positive().describe('최신 화면의 요소 번호');
const reason = z.string().max(500).describe('이유. 사용자에게 보입니다');
const text = (max: number) => z.string().min(1).max(max);

export const FINISH_CODES = ['connected', 'key_saved_test_pending', 'provider_review', 'no_free_api', 'user_rejected', 'blocked'] as const;

/** 지금까지 만든 도구의 입력. 여기에 없는 도구는 모델에 알리지 않고, 불러도 실행하지 않는다. */
export const TOOL_INPUTS = {
  set_goal: z.object({
    goal: text(500).describe('필요한 데이터, 지역, 갱신 주기를 한두 문장으로'),
    assumptions: z.string().max(500).optional().describe('요청에 없어 가정한 것. 사용자에게 보입니다'),
  }),
  search_web: z.object({ query: text(200) }),
  propose_candidates: z.object({
    candidates: z.array(z.object({
      name: text(100), provider: text(100).describe('제공기관'), docsUrl: httpUrlSchema.describe('이 API의 공식 문서'),
      issueUrl: httpUrlSchema.describe('키를 신청하는 페이지'),
      cost: z.enum(['free', 'free_tier_no_card', 'paid', 'unknown']), quota: z.string().max(200).nullable().describe('호출 한도. 모르면 null'),
      approval: z.enum(['auto', 'manual']).nullable().describe('자동 승인인지 담당자 심사인지. 모르면 null'),
      reason: text(300).describe('이 요청에 맞는 이유. 사용자에게 보입니다'),
      evidenceUrls: z.array(httpUrlSchema).min(1).max(5).describe('위 내용을 확인한 페이지. 이번 작업에서 직접 연 주소만'),
    })).min(1).max(3),
  }),
  open_url: z.object({ url: text(4000) }),
  click: z.object({ ref, reason }),
  fill: z.object({ ref, text: z.string().max(5000) }),
  select: z.object({ ref, option: z.string().max(500).describe('항목 이름 그대로') }),
  set_checked: z.object({ ref, checked: z.boolean() }),
  screenshot: z.object({ reason }),
  ask_user: z.object({ question: text(1000) }),
  request_takeover: z.object({ reason: text(500) }),
  go_retrieve: z.object({ reason }),
  go_apply: z.object({ reason }),
  save_key: z.object({ secretRef: z.string().regex(/^\[SECRET_\d+\]$/), envName: envNameSchema }),
  test_key: z.object({ request: testRequestSchema }),
  finish: z.object({ code: z.enum(FINISH_CODES), message: z.string().max(1000) }),
};
export type BuiltTool = keyof typeof TOOL_INPUTS;
export type ToolInput<T extends BuiltTool> = z.infer<(typeof TOOL_INPUTS)[T]>;

const DESCRIPTIONS: Record<BuiltTool, string> = {
  set_goal: '요청을 구체적인 목표로 정리하고 찾기를 시작합니다.',
  search_web: '웹을 검색합니다. 개인정보와 키는 넣지 않습니다.',
  propose_candidates: '사용자가 고를 무료 API 후보 1~3개를 알맞은 순서로 냅니다. 비용과 근거는 프로그램이 다시 확인합니다.',
  open_url: '발급 사이트나 공식 문서의 주소를 엽니다.',
  click: '링크나 버튼을 누릅니다. 필요한 승인은 프로그램이 사용자에게 받습니다. 체크박스에는 쓰지 않습니다.',
  fill: '글자 입력란을 채웁니다. 가려진 값은 넣을 수 없습니다.',
  select: '드롭다운에서 항목을 고릅니다.',
  set_checked: '체크박스나 라디오 버튼을 설정합니다.',
  screenshot: '글자만으로 화면을 이해할 수 없을 때만 화면을 찍습니다. 입력란은 가려집니다. 키나 개인정보가 보이는 화면은 찍을 수 없습니다.',
  ask_user: '사용자만 아는 정보를 묻습니다. 비밀번호, 인증번호, 키는 묻지 않습니다.',
  request_takeover: '스스로 할 수 없는 일을 사용자가 작업용 Chrome에서 직접 하도록 넘깁니다.',
  go_retrieve: '신청이 끝났거나 이미 신청한 API일 때, 키를 찾는 단계로 넘어갑니다.',
  go_apply: '신청이 안 된 것을 확인했을 때 신청 단계로 돌아갑니다. 한 번만 쓸 수 있습니다.',
  save_key: '현재 화면의 키를 저장합니다. 키 값 대신 [SECRET_1] 같은 자리표시를 지정합니다.',
  test_key: '저장한 키로 API를 한 번 호출합니다. 키가 들어갈 자리는 {KEY}로 적습니다. GET만 됩니다.',
  finish: '작업을 끝냅니다. connected는 테스트 호출이 성공했을 때만 쓸 수 있습니다.',
};

export const isBuilt = (name: string): name is BuiltTool => Object.hasOwn(TOOL_INPUTS, name);

export function toolSpecs(phase: Phase): ToolSpec[] {
  return PHASE_TOOLS[phase].filter(isBuilt).map((name) => ({
    name,
    description: DESCRIPTIONS[name],
    inputSchema: z.toJSONSchema(TOOL_INPUTS[name], { io: 'input' }),
  }));
}

/** 추천은 작업이 아니라서 단계 도구와 따로 둔다. */
export const RECOMMEND_INPUT = z.object({
  items: z.array(z.object({
    name: text(100), provider: text(100).describe('제공기관'), reason: text(300).describe('이 서비스에 어떻게 쓰이는지 한 문장'),
    url: z.string().max(4000).describe('검색 결과에 나온 공식 페이지 주소 그대로'), cost: z.enum(['free', 'paid', 'unknown']),
  })).max(5),
});
export const recommendTools = (): ToolSpec[] => [
  ...toolSpecs('discover').filter((t) => t.name === 'search_web'),
  { name: 'recommend', description: '추천할 무료 API를 알맞은 순서로 냅니다. 최대 3개만 보여줍니다. 없으면 빈 목록을 냅니다.', inputSchema: z.toJSONSchema(RECOMMEND_INPUT, { io: 'input' }) },
];
