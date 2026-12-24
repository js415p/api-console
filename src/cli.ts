import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { AiSettings, PROVIDERS } from './agent/aiSettings.ts';
import { BrowserSession } from './browser/session.ts';
import { candidateFrom, defaultEnvName } from './jobs/candidate.ts';
import { JobManager } from './jobs/manager.ts';
import { OsKeyStore } from './secrets/keyStore.ts';
import { envNameSchema } from './shared/schemas.ts';
import type { Job } from './shared/types.ts';
import { dataDir, JsonStore } from './store/store.ts';
import { createTerminalGateway } from './terminal.ts';

const HELP = `사용법
  npm run agent -- "<필요한 API>" [--docs <공식 문서 주소>] [--purpose "<활용 목적>"] [--name <환경변수 이름>] [--site <발급 사이트 출처>]
  npm run agent -- --resume     일시 중지한 작업 이어서 하기
  npm run agent -- --set-key    내 AI 키 등록하거나 바꾸기
  npm run agent -- --remove-key 등록한 AI 키 지우기
  npm run agent -- --logout     작업용 Chrome의 로그인 상태 지우기

예시
  npm run agent -- "서울 미세먼지 정보가 필요해" --purpose "산책 알림 앱 개발"
  npm run agent -- "기상청 단기예보" --docs https://www.data.go.kr/data/15084084/openapi.do --purpose "개인 날씨 알림 앱 개발"

--docs가 없으면 에이전트가 웹에서 무료 API를 찾아 후보를 보여줍니다. 고르기 전에는 신청하지 않습니다.
웹 검색에는 AI 사용료와 별도로 검색 요금이 붙습니다.
실제 사이트에서 실행하면 본인 계정에 신청 기록이 남고, AI 모델 사용 요금이 나옵니다.`;

const SERVICE = 'cli';
const profileDir = path.join(dataDir(), 'chrome-profile');

class UsageError extends Error {}

async function registerKey(settings: AiSettings): Promise<number> {
  const gateway = createTerminalGateway();
  try {
    console.log(`AI 키를 등록합니다. 제공사는 키를 보고 자동으로 구분합니다.\n${Object.values(PROVIDERS).map((p) => `  · ${p.label}: ${p.keyPage}`).join('\n')}\n키는 운영체제 보안 저장소에만 저장하고, 그 제공사에 보낼 때만 씁니다.`);
    const apiKey = await gateway.secret('키를 붙여 넣고 Enter를 눌러 주세요.');
    if (!apiKey) return 1;
    const model = await gateway.prompt(`사용할 모델 이름 (모르면 그냥 Enter)`);
    if (model === null) return 1;
    console.log('키를 확인하는 중입니다. 요금은 나오지 않습니다.');
    const saved = await settings.save({ apiKey, model });
    console.log(`등록했습니다. 모델: ${saved.model}`);
    return 0;
  } finally {
    gateway.close();
  }
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      docs: { type: 'string' }, site: { type: 'string' }, purpose: { type: 'string' }, name: { type: 'string' },
      resume: { type: 'boolean' }, 'set-key': { type: 'boolean' }, 'remove-key': { type: 'boolean' }, logout: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.logout) {
    fs.rmSync(profileDir, { recursive: true, force: true });
    console.log('작업용 Chrome의 로그인 상태를 지웠습니다.');
    return 0;
  }
  if (fs.existsSync('.env')) process.loadEnvFile('.env');
  const keyStore = new OsKeyStore();
  const settings = new AiSettings({ file: path.join(dataDir(), 'settings.json'), keyStore, env: process.env });
  if (values['remove-key']) {
    await settings.remove();
    console.log('등록한 AI 키를 이 컴퓨터에서 지웠습니다. 키 자체를 없애려면 제공사 사이트에서 폐기하세요.');
    return 0;
  }
  if (values['set-key']) return registerKey(settings);
  const request = positionals.join(' ').trim();
  if (values.help || (!values.resume && !request)) {
    console.log(HELP);
    return values.help ? 0 : 1;
  }

  const ai = await settings.connect();
  if (!ai) throw new UsageError('등록한 AI 키가 없습니다. 먼저 등록해 주세요: npm run agent -- --set-key');

  const store = new JsonStore(path.join(dataDir(), 'state.json'));
  const gateway = createTerminalGateway();
  let browser: BrowserSession | undefined;
  try {
    const agreed = await gateway.confirm(
      `시작하기 전에 확인해 주세요.\n  · 화면의 글자가 AI 모델(${ai.model})로 전송됩니다. 키, 이메일, 휴대전화 번호는 가리지만 이름, 아이디, 소속은 전송될 수 있습니다.\n  · 사용한 만큼 ${ai.source === 'user' ? '등록한' : '.env에 있는'} 키의 계정에 요금이 나옵니다.\n  · 신청하면 본인 계정에 기록이 남습니다. 사이트 약관이 자동화를 허용하는지 먼저 확인하세요.\n계속할까요?`,
    );
    if (!agreed) return 1;

    let start: (manager: JobManager) => Promise<Job>;
    if (values.resume) {
      const job = store.load().jobs.findLast((j) => j.serviceId === SERVICE && j.status === 'paused');
      if (!job) throw new UsageError('이어서 할 작업이 없습니다.');
      if (!(await gateway.confirm(`"${job.request}" 작업을 이어서 할까요?`))) return 1;
      start = (manager) => manager.resume(job.id);
    } else if (!values.docs) {
      const envName = values.name === undefined ? undefined : envNameSchema.parse(values.name);
      start = (manager) => manager.start({ serviceId: SERVICE, request, ...(envName ? { envName } : {}), ...(values.purpose ? { purpose: values.purpose } : {}) });
    } else {
      const docs = values.docs;
      const candidate = candidateFrom({ request, docsUrl: docs, site: values.site });
      const envName = envNameSchema.parse(values.name ?? defaultEnvName(docs));
      // 사용자가 고를 때 발급 사이트의 출처를 보여주고 확정한다.
      const ok = await gateway.confirm(`${request}\n  공식 문서: ${docs}\n  발급 사이트: ${candidate.issueSite.origins.join(', ')}\n  환경변수 이름: ${envName}\n이 사이트에서만 입력하고 신청합니다. 받은 키는 같은 기관의 API로 한 번 보내 확인합니다. 맞습니까?`);
      if (!ok) return 1;
      const purpose = values.purpose;
      start = (manager) => manager.start({ serviceId: SERVICE, request, candidate, envName, testCallAgreed: true, ...(purpose ? { purpose } : {}) });
    }

    browser = await BrowserSession.open({ profileDir });
    const manager = new JobManager({
      store, keyStore, model: ai.client, search: ai.search, gateway, browser,
      run: { log: (e) => console.log(`  · ${e.step}단계 [${e.phase}] ${[e.event, e.target, e.verdict, e.result, e.tokens && `${e.tokens} 토큰`].filter(Boolean).join(' → ')}`) },
    });
    const stop = () => { for (const job of manager.jobs()) manager.cancel(job.id); };
    gateway.onInterrupt = stop;
    process.once('SIGINT', stop);

    const job = await start(manager);
    console.log(`\n결과: ${job.result?.code} · ${job.result?.message}`);
    console.log(`${job.steps}단계, 입력 ${job.usage.inputTokens} · 출력 ${job.usage.outputTokens} 토큰${job.usage.searches ? `, 웹 검색 ${job.usage.searches}번` : ''}`);
    if (job.status === 'paused') console.log('이어서 하려면: npm run agent -- --resume');
    return job.status === 'succeeded' || job.status === 'paused' ? 0 : 1;
  } finally {
    gateway.close();
    await browser?.close().catch(() => {});
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`오류: ${error instanceof Error ? error.message : '알 수 없는 오류'}`);
  process.exitCode = 1;
}
