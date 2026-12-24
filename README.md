# API 콘솔

내 서비스에 필요한 데이터 API를 에이전트가 찾고, 신청하고, 키를 받아 연결해 주는 로컬 웹 콘솔입니다.
현재는 **프로토타입 개발 중**입니다. 콘솔 화면, API 찾기와 추천, GitHub 저장소 연결까지 만들었고 모의 사이트에서는 끝까지 동작합니다. 아래는 아직 확인하지 못했습니다.

- 실제 AI 모델의 성공률 (AI 키를 등록한 뒤 `npm run eval`)
- 실제 발급 사이트에서의 신청과 로그인 패널
- 실제 웹 검색으로 API를 찾고 추천하는 품질
- 실제 Mac에서 파일을 더블클릭해 켜기 (GitHub의 macOS에서는 콘솔 실행과 모의 사이트 테스트 통과)

## 실행

Windows에서는 `start-demo.cmd`(체험) 또는 `start.cmd`(실제)를, macOS에서는 `start-demo.command` 또는 `start.command`를 더블클릭하면 됩니다. 브라우저가 자동으로 열립니다. 자동으로 열지 않으려면 명령 뒤에 `-- --no-open`을 붙입니다.

```bash
npm install
npm run dev:demo   # 체험 모드: 모의 사이트, AI 키와 요금 없음
npm run dev        # 실제 콘솔: 설정에서 본인의 AI 키를 등록해야 에이전트를 쓸 수 있음
```

진행 상황은 [docs/PLAN.md](docs/PLAN.md)에 있습니다.

## 어떻게 동작하나

1. 콘솔에서 GitHub 저장소를 연결합니다. 에이전트가 문서와 구성을 읽어 서비스 내용을 정리합니다.
2. 에이전트의 추천을 고르거나 "미세먼지 API가 필요해"처럼 요청합니다.
3. 에이전트가 웹에서 후보를 찾아 비교하고, 사용자가 하나를 고릅니다.
4. 로그인이 필요하면 콘솔 안 작은 패널에서 직접 로그인합니다.
5. 에이전트가 신청서를 쓰고, 사용자가 실제 입력값을 확인한 뒤 승인합니다.
6. 키를 저장하고 한 번 호출해 본 뒤 서비스에 연결합니다.

## 문서

| 문서 | 내용 |
|---|---|
| [CLAUDE.md](CLAUDE.md) | 코딩 에이전트가 항상 따르는 규칙 |
| [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) | 요구사항과 완료 기준 |
| [docs/PLAN.md](docs/PLAN.md) | 개발 순서와 체크리스트 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 구조, 타입, 서버 API |
| [docs/AGENT_WORKFLOW.md](docs/AGENT_WORKFLOW.md) | 에이전트 단계와 도구 |
| [docs/SECURITY.md](docs/SECURITY.md) | 승인, 가림, 로그인 규칙 |
| [docs/UI_SPEC.md](docs/UI_SPEC.md) | 콘솔 화면 |
| [docs/TEST_SPEC.md](docs/TEST_SPEC.md) | 에이전트 테스트 명세 |
| `.claude/skills/` | 반복 작업용 스킬 |
| `.claude/rules/` | 특정 폴더를 다룰 때만 적용되는 규칙 |
| `reference/apikit/` | 앞서 만든 명령줄 시제품 |

## 준비물

- Node.js 22.12 이상, Chrome
- 본인의 AI 키 (Gemini 무료 등급, Claude, OpenAI. 에이전트 실행용이며 사용량만큼 본인 계정에 요금 발생. 웹 검색은 1,000회에 $10가 따로 붙음)
- 공공데이터포털 계정 (실제 사이트 테스트용)

AI 키는 콘솔의 설정이나 `npm run agent -- --set-key`로 등록합니다. 운영체제 보안 저장소에만 저장되며, `--remove-key`로 지울 수 있습니다. `npm run demo`와 테스트에는 필요 없습니다.

개발할 때는 등록하는 대신 `.env`에 넣을 수도 있습니다. 등록한 키가 있으면 그 키를 먼저 씁니다.

```bash
# 키는 하나만 넣고, 모델은 비우면 기본 모델을 씁니다
AGENT_ANTHROPIC_API_KEY=
AGENT_OPENAI_API_KEY=
AGENT_GEMINI_API_KEY=
AGENT_MODEL=
```

변수 이름을 일부러 `ANTHROPIC_API_KEY`와 다르게 했습니다. 그 이름을 셸에 설정하면 Claude Code가 구독 대신 API 키를 쓸 수 있기 때문입니다.

## 개발하기

코드를 바꾼 뒤에는 모두 통과하는지 확인합니다. 흐름 테스트에는 Chrome이 필요하고, 인터넷과 AI 키는 쓰지 않습니다.

```bash
npm run typecheck && npm run lint && npm test && npm run test:flow
```

Claude Code에서는 `/next-task`로 한 작업씩 진행합니다.

| 스킬 | 언제 쓰나 |
|---|---|
| `/next-task` | 다음 작업 하나를 끝까지 진행할 때 |
| `/security-check` | 에이전트, 브라우저, 서버 코드를 바꾼 뒤 |
| `/add-browser-tool` | 에이전트 도구를 추가하거나 바꿀 때 |
| `/add-mock-site` | 새 테스트 상황이 필요할 때 |
| `/run-agent-eval` | 실제 모델로 성능을 잴 때 (요금 발생) |
| `/live-check` | 실제 사이트로 확인할 때 (사용자와 함께) |

작업 하나가 끝날 때마다 커밋하고, 마일스톤이 바뀌면 새 대화로 시작하는 것을 권합니다.
