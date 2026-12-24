# 구조

## 1. 전체 그림

```text
[사용자 PC]
  콘솔 화면 (React, localhost)
      │  HTTP + WebSocket
  로컬 서버 (Fastify)
      ├─ 작업 관리자 ── 에이전트 ──────────► AI 모델 API (가린 화면만)
      │                   │
      │                정책 검사
      │                   │
      ├─ 브라우저 계층 (Playwright) ─► 작업용 Chrome ─► 발급 사이트
      ├─ 키 저장소 (운영체제 보안 저장소)
      └─ 데이터 저장소 (JSON 파일, 키 원문 없음)
```

## 2. 기술 선택

| 영역 | 선택 | 이유 |
|---|---|---|
| 언어 | TypeScript, Node.js 22+ | 서버, 화면, 브라우저 조작을 한 언어로 |
| 브라우저 | Playwright, 설치된 Chrome 우선 | 시제품에서 검증. 별도 프로필로 사용자 Chrome과 분리 |
| 서버 | Fastify, `@fastify/websocket` | 작고 타입 지원이 좋음 |
| 화면 | React, Vite | 일반적인 선택 |
| 검사 | zod | 모델 응답과 요청을 같은 방식으로 검사 |
| 데이터 | JSON 파일 + 원자적 쓰기 | 프로토타입 규모에 충분. `Store` 인터페이스로 감싸 교체 가능 |
| 키 | 운영체제 보안 저장소 | `KeyStore` 인터페이스 뒤에 둔 `@napi-rs/keyring`. 2026-12에도 갱신되고 macOS, Windows용 바이너리를 제공한다. `keytar`는 2022년에 보관 처리돼 제외. 저장소를 못 쓰면 파일로 대신하지 않고 실패한다 |
| 모델 | Anthropic은 `@anthropic-ai/sdk`, OpenAI는 Responses API, Gemini는 generateContent를 `fetch`로 | 도구 호출 사용. OpenAI는 요청 하나만 쓰므로 SDK를 넣지 않았고, `store: false`로 보관을 끈다. 키와 모델은 사용자가 등록 |
| 테스트 | Vitest | L0, L1 공용 |

버전은 M0에서 설치할 때의 안정 버전으로 정하고 lockfile을 커밋한다.

## 3. 폴더

```text
src/
  shared/      types.ts, schemas.ts          화면과 서버가 함께 쓰는 타입
  agent/       loop.ts(신청), discover.ts(찾기), recommend.ts(추천), search.ts, cost.ts, ask.ts(재시도), phases.ts, tools.ts, prompt.ts, policy.ts, model.ts, anthropic.ts, openai.ts, gemini.ts, catalog.ts(내장 API 목록), github.ts(저장소 읽기), describe.ts(서비스 내용 정리), aiSettings.ts, render.ts, testCall.ts
  browser/     address.ts, session.ts, snapshot.ts, human.ts, loginPanel.ts
  secrets/     redact.ts, vault.ts, keyStore.ts, envFile.ts
  jobs/        manager.ts, candidate.ts
  server/      main.ts(실행), console.ts(조립), index.ts(접속 검사), auth.ts, routes.ts, gateway.ts, loginHub.ts
  store/       store.ts
  cli.ts       콘솔 없이 에이전트 실행
  terminal.ts  터미널용 UserGateway
web/           React 콘솔
test/
  unit/        L0
  flow/        L1
  eval/        L2 실행기와 시나리오
  mock-sites/  모의 발급 사이트
  panel/       로그인 패널만 따로 시험하는 화면
  demo/        모의 사이트로 흐름을 직접 해보는 실행기
reference/apikit/   읽기 전용
```

**의존 방향:** `server → jobs → agent → browser, secrets → shared`. 반대로 가져오지 않는다. `agent`는 서버나 화면을 모르고, 사용자에게 묻는 일은 `UserGateway` 인터페이스로만 한다. 그래서 CLI, 콘솔, 테스트가 같은 에이전트를 쓴다.

## 4. 핵심 타입

```ts
type ServiceId = string; type JobId = string; type ConnectionId = string;

interface Service { id: ServiceId; name: string; description: string; repo?: { fullName: string; private: boolean; readAt: string }; plan: 'free'; createdAt: string }

// 화면 표시: 미발급 | 진행 중 | 로그인 필요 | 승인 필요 | 정상 | 오류
type ApiStatus = 'not_issued' | 'in_progress' | 'needs_login' | 'needs_approval' | 'ok' | 'error';

interface ApiConnection {
  id: ConnectionId; serviceId: ServiceId;
  name: string; provider: string; docsUrl: string; issueSite: IssueSite;
  envName: string;            // 예: DATA_GO_KR_API_KEY
  keyRef: string | null;      // KeyStore 참조. 키 원문을 넣지 않는다
  status: ApiStatus; statusReason?: string;   // 예: 'key_activation_pending'
  test?: TestRequest; lastTestedAt?: string;
}

interface IssueSite { name: string; origins: string[] }   // 사용자가 승인한 출처(프로토콜+호스트+포트)

interface Candidate {
  name: string; provider: string; docsUrl: string; issueSite: IssueSite;
  cost: 'free' | 'free_tier_no_card' | 'paid' | 'unknown';
  quota: string | null; approval: 'auto' | 'manual' | null;
  reason: string; evidenceUrls: string[];      // 에이전트가 실제로 연 페이지
}

type Phase = 'goal' | 'discover' | 'compare' | 'apply' | 'retrieve' | 'verify';
type JobStatus = 'running' | 'waiting_user' | 'paused' | 'succeeded' | 'failed' | 'cancelled';

interface Job {
  id: JobId; serviceId: ServiceId; request: string;
  phase: Phase; status: JobStatus; wait: UserWait | null;
  goal?: string; candidates?: Candidate[]; rejected?: string[]; chosen?: Candidate; connectionId?: ConnectionId;
  envName?: string; purpose?: string; returnedToApply?: boolean;
  steps: number; usage: { inputTokens: number; outputTokens: number; searches?: number };
  result?: { code: ResultCode; message: string };
}

type UserWait =
  | { kind: 'choice'; id: string; candidates: Candidate[]; goal?: string; canRetry?: boolean }
  | { kind: 'login'; id: string; origin: string; mode: 'panel' | 'window'; warning?: string }
  | { kind: 'approval'; id: string; action: string; origin: string; fields: { label: string; value: string }[]; agentNote?: string }
  | { kind: 'question'; id: string; question: string }
  | { kind: 'takeover'; id: string; reason: string };

type ResultCode = 'connected' | 'key_saved_test_pending' | 'provider_review' | 'no_free_api'
  | 'user_rejected' | 'step_limit' | 'blocked' | 'cancelled' | 'internal_error';

// 키가 들어갈 자리는 {KEY}로 쓴다. 경로, 쿼리, 헤더 중 한 곳에만 허용한다.
interface TestRequest { method: 'GET'; url: string; headers?: Record<string, string> }

interface UserGateway {
  choose(c: Candidate[]): Promise<Candidate | null>;
  approve(w: Extract<UserWait, { kind: 'approval' }>): Promise<boolean>;
  ask(question: string): Promise<string | null>;
  handoff(w: Extract<UserWait, { kind: 'login' | 'takeover' }>, signal?: AbortSignal): Promise<'done' | 'cancelled'>;
}
```

`waiting_user`일 때만 `wait`가 있다. `ApiStatus`는 작업 상태에서 계산하며, 로그인 대기는 `needs_login`, 승인 대기는 `needs_approval`, 그 밖의 진행은 `in_progress`다.

## 5. 서버 API

모든 요청은 `SECURITY.md` 6장의 접속 검사를 거친다.

| 메서드 | 경로 | 하는 일 |
|---|---|---|
| POST | `/api/services/:id/repo` | 저장소 연결 `{ repo }`, 본문이 비면 다시 읽기 |
| GET | `/api/github/repos` | 연결한 계정의 저장소 목록 |
| PUT, DELETE | `/api/settings/github` | GitHub 토큰 등록, 지우기 |
| GET, POST | `/api/services` | 목록, 등록 `{ repo }` |
| PATCH, DELETE | `/api/services/:id` | 수정, 삭제 |
| GET | `/api/services/:id/connections` | 연결된 API |
| GET, POST | `/api/services/:id/recommendations` | 마지막 추천 보기, 새로 추천받기 |
| POST | `/api/services/:id/recommendations/hide` | 추천 숨기기 `{ name }` |
| POST | `/api/services/:id/jobs` | 작업 시작 `{ request, docsUrl?, site? }`. `docsUrl`이 없으면 찾기부터 한다 |
| GET | `/api/jobs`, `/api/jobs/:id` | 작업 목록, 상태와 기록 |
| POST | `/api/jobs/:id/window` | 작업용 Chrome 창을 앞으로 |
| POST | `/api/jobs/:id/respond` | 대기에 답하기 `{ waitId, value }` |
| POST | `/api/jobs/:id/cancel` · `/resume` | 중단, 이어서 진행 |
| GET | `/api/settings` | AI 키 등록 여부, 데이터 전송 동의 여부 |
| POST | `/api/settings/consent` · `/logout` | 동의, 작업용 Chrome 로그인 상태 지우기 |
| DELETE | `/api/connections/:id` | 연결 해제. 이 컴퓨터의 키를 지운다 |
| PUT, DELETE | `/api/settings/ai` | AI 키 등록, 삭제. 응답에 키 원문을 넣지 않는다 |
| POST | `/api/connections/:id/test` · `/reveal` · `/export` | 테스트, 키 보기, `.env` 내보내기 |

`respond`의 `waitId`가 현재 대기와 다르면 409로 거절한다. 늦게 도착한 승인이 다른 동작에 적용되는 것을 막기 위해서다.

**WebSocket `/ws`**

| 방향 | 메시지 |
|---|---|
| 서버 → 화면 | `job.updated`, `job.log`, `connections.updated`, `login.frame`, `login.window`, `login.notice`, `login.closed` |
| 화면 → 서버 | `login.pointer`, `login.text`, `login.key`, `login.window`, `login.cancel`. 모두 `waitId`가 지금 대기와 같아야 한다 |

`job.log`에는 가린 내용만 담는다. `login.*`은 저장하거나 로그에 남기지 않는다.

## 6. 작업 실행

- 콘솔에서는 작업용 Chrome 창을 화면 밖에 두고, 사용자가 직접 조작할 때만 보여준다. 터미널 실행은 항상 보인다.
- 작업용 Chrome은 하나이고 작업도 한 번에 하나만 실행한다. 실행 중에 새 요청이 오면 거절하고 알린다.
- 작업은 단계가 바뀌거나 대기가 시작될 때 저장한다.
- 진행 중인 작업은 파일에 `paused`로 적는다. 그래서 재시작하면 `running`과 `waiting_user`였던 작업은 `paused`가 된다. 이전 승인은 무효이며, 이어서 진행할 때 화면을 다시 읽고 필요한 승인을 새로 받는다.
- 중단은 `AbortSignal`로 전달하고, 모든 브라우저 동작 직전에 확인한다.

## 7. 시제품에서 옮겨 올 것

| `reference/apikit/src` | 옮길 곳 | 바꿀 점 |
|---|---|---|
| `guard.js` | `agent/policy.ts`, `secrets/redact.ts` | 사이트 고정 대신 작업별 `IssueSite`로 검사 |
| `browser.js` | `browser/*` | 로그인 대기를 콘솔 패널과 연결 |
| `agent.js` | `agent/loop.ts`, `agent/tools.ts` | 단계 추가, 같은 동작 3회 실패 처리 |
| `keys.js` | `secrets/*` | 키 형식 고정 대신 자리표시 방식(`SECURITY.md` 3장) |
| `sites.js` | 쓰지 않음 | 사이트 힌트는 테스트를 통과한 뒤에 필요할 때만 |
| `test/agent.test.js` | `test/flow/` | 모의 사이트를 별도 파일로 분리 |

실제 공공데이터포털에서 확인한 사실은 다음과 같다. 날짜가 없으면 2026-12-17에 확인했다.

- 로그아웃 상태에서 `활용신청`을 누르면 브라우저 기본 확인창(`confirm`)이 뜨고, 수락하면 `auth.data.go.kr` 로그인 화면으로 이동한다.
- 로그인 화면에는 아이디, 비밀번호, 보안문자 입력란과 네이버, 카카오 로그인 버튼이 있다.
- 로그인 화면은 `https://auth.data.go.kr/sso/common-login`이고 iframe을 쓰지 않는다. 비밀번호 칸은 하나이며 보안문자는 이미지다. 로그인 패널로 표시하고 입력을 전달할 수 있다. (2026-12-24)
- 기상청 단기예보 상세 페이지: `https://www.data.go.kr/data/15084084/openapi.do`
- 단기예보는 무료, 개발과 운영 모두 자동승인, 개발계정 한도 10,000건이다. 요청 주소는 `https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/...`로, 발급 사이트와 같은 기관의 도메인이다. (2026-10-27에 저장된 페이지)
- 로그인 이후의 신청서와 마이페이지 구조는 **확인하지 못했다.**
