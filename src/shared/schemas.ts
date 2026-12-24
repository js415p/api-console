import { z } from 'zod';

// 데이터 모양은 여기 한 곳에서만 정하고, types.ts가 타입을 꺼내 쓴다.

const id = z.string().min(1);
const time = z.iso.datetime();

const parseUrl = (raw: string): URL | null => (URL.canParse(raw) ? new URL(raw) : null);

/** 화면에 링크로 보여줄 수 있는 주소. http(s)만 허용한다. */
export const httpUrlSchema = z.string().refine((raw) => {
  const url = parseUrl(raw);
  return url !== null && /^https?:$/.test(url.protocol) && !url.username && !url.password;
}, 'http(s) 주소가 아닙니다.');

/** 프로토콜 + 호스트 + 포트. 경로나 끝의 /가 붙으면 거절한다. */
export const originSchema = httpUrlSchema.refine((raw) => parseUrl(raw)?.origin === raw, '출처 형식이 아닙니다.');

export const phaseSchema = z.enum(['goal', 'discover', 'compare', 'apply', 'retrieve', 'verify']);
export const jobStatusSchema = z.enum(['running', 'waiting_user', 'paused', 'succeeded', 'failed', 'cancelled']);
export const apiStatusSchema = z.enum(['not_issued', 'in_progress', 'needs_login', 'needs_approval', 'ok', 'error']);
export const resultCodeSchema = z.enum([
  'connected', 'key_saved_test_pending', 'provider_review', 'no_free_api',
  'user_rejected', 'step_limit', 'blocked', 'cancelled', 'internal_error',
]);

export const envNameSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, '영문, 숫자, 밑줄만 쓸 수 있습니다.');

export const serviceSchema = z.object({
  id,
  name: z.string().trim().min(1),
  description: z.string(),
  /** 이름과 설명을 읽어 온 저장소 */
  repo: z.object({ fullName: z.string().min(1), private: z.boolean(), readAt: time }).optional(),
  plan: z.literal('free'),
  createdAt: time,
});

export const issueSiteSchema = z.object({
  name: z.string().min(1),
  origins: z.array(originSchema).min(1),
});

const KEY_SLOT = '{KEY}';
const countSlots = (text: string) => text.split(KEY_SLOT).length - 1;

export const testRequestSchema = z
  .object({
    method: z.literal('GET'),
    url: httpUrlSchema,
    headers: z.record(z.string().regex(/^[A-Za-z0-9-]+$/), z.string().regex(/^[^\r\n\0]*$/)).optional(),
  })
  .superRefine((request, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    // 호스트에 키가 들어가면 DNS 조회로 새고, # 뒤는 서버로 가지 않는다.
    const [, authority = '', rest = ''] = /^https?:\/\/([^/?#\\]*)(.*)$/is.exec(request.url) ?? [];
    if (countSlots(authority) > 0) fail('키는 호스트에 넣을 수 없습니다.');
    if (rest.includes('#')) fail('주소에 #을 쓸 수 없습니다.');
    const slots = countSlots(rest) + Object.values(request.headers ?? {}).reduce((sum, v) => sum + countSlots(v), 0);
    if (slots !== 1) fail('{KEY}는 경로, 쿼리, 헤더 중 정확히 한 곳에 있어야 합니다.');
  });

export const apiConnectionSchema = z.object({
  id,
  serviceId: id,
  name: z.string().min(1),
  provider: z.string(),
  docsUrl: httpUrlSchema,
  issueSite: issueSiteSchema,
  envName: envNameSchema,
  keyRef: z.string().min(1).nullable(),
  status: apiStatusSchema,
  statusReason: z.string().optional(),
  test: testRequestSchema.optional(),
  lastTestedAt: time.optional(),
});

export const candidateSchema = z.object({
  name: z.string().min(1),
  provider: z.string().min(1),
  docsUrl: httpUrlSchema,
  issueSite: issueSiteSchema,
  cost: z.enum(['free', 'free_tier_no_card', 'paid', 'unknown']),
  quota: z.string().nullable(),
  approval: z.enum(['auto', 'manual']).nullable(),
  reason: z.string().min(1),
  evidenceUrls: z.array(httpUrlSchema).min(1),
});

/** 서비스 설명으로 추천한 API. 발급을 요청하면 처음부터 다시 확인한다 */
export const recommendationSchema = z.object({ name: z.string().min(1), provider: z.string().min(1), reason: z.string().min(1), url: httpUrlSchema });

export const userWaitSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('choice'), id, candidates: z.array(candidateSchema).min(1).max(3), goal: z.string().optional(), canRetry: z.boolean().optional() }),
  z.object({ kind: z.literal('login'), id, origin: originSchema, mode: z.enum(['panel', 'window']), warning: z.string().optional() }),
  z.object({
    kind: z.literal('approval'),
    id,
    action: z.string().min(1),
    origin: originSchema,
    fields: z.array(z.object({ label: z.string(), value: z.string() })),
    consents: z.array(z.string()).optional(),   // 이 동작과 함께 동의하게 되는 항목
    agentNote: z.string().optional(),
  }),
  z.object({ kind: z.literal('question'), id, question: z.string().min(1) }),
  z.object({ kind: z.literal('takeover'), id, reason: z.string().min(1) }),
]);

const count = z.number().int().nonnegative();

export const jobSchema = z
  .object({
    id,
    serviceId: id,
    request: z.string().trim().min(1),
    phase: phaseSchema,
    status: jobStatusSchema,
    wait: userWaitSchema.nullable(),
    goal: z.string().optional(),
    chosen: candidateSchema.optional(),
    connectionId: id.optional(),
    steps: count,
    envName: envNameSchema.optional(),
    purpose: z.string().optional(),
    testCallAgreed: z.boolean().optional(),
    returnedToApply: z.boolean().optional(),   // go_apply는 작업당 한 번만 쓸 수 있다
    candidates: z.array(candidateSchema).max(3).optional(),   // 찾은 후보. 고르기 전에 꺼져도 다시 찾지 않는다
    rejected: z.array(z.string()).optional(),                 // 사용자가 거절한 후보 이름
    usage: z.object({ inputTokens: count, outputTokens: count, searches: count.optional() }),
    result: z.object({ code: resultCodeSchema, message: z.string() }).optional(),
  })
  .refine((job) => (job.status === 'waiting_user') === (job.wait !== null), {
    path: ['wait'],
    message: 'waiting_user일 때만 wait가 있어야 합니다.',
  });

export const panelKeySchema = z.enum([
  'Backspace', 'Delete', 'Tab', 'ShiftTab', 'Enter', 'Home', 'End', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'SelectAll',
]);

/** 화면 → 서버. 내용을 기록하지 않는다. */
export const panelInputSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('login.pointer'), waitId: id, frameId: count, x: z.number().min(0).max(1), y: z.number().min(0).max(1) }),
  z.object({ type: z.literal('login.text'), waitId: id, text: z.string().min(1).max(500) }),
  z.object({ type: z.literal('login.key'), waitId: id, key: panelKeySchema }),
  z.object({ type: z.literal('login.window'), waitId: id }),   // Chrome 창에서 하기
  z.object({ type: z.literal('login.cancel'), waitId: id }),   // 작업 중단
]);
