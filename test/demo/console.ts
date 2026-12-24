// 콘솔 체험 모드. 모의 사이트와 정해진 규칙으로 움직여 AI 키와 요금이 필요 없고, 끝나면 모두 지운다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadAssets, startConsole } from '../../src/server/console.ts';
import { openInBrowser } from '../../src/server/open.ts';
import { MemoryKeyStore } from '../flow/harness.ts';
import { startPortal } from '../mock-sites/portal-basic/index.ts';
import { startDocsMixed } from '../mock-sites/docs-mixed/index.ts';
import { fakeGithub, SAMPLE_REPO } from './github.ts';
import { createDemoModel, createDemoSearch } from './model.ts';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-console-demo-'));
const portal = await startPortal({ prefilled: true });
const docs = await startDocsMixed();
const results = [
  { title: '모의 단기예보', url: portal.docsUrl, snippet: '시간대별 날씨 예보. 비용 무료' },
  { title: '모의 대기오염정보', url: docs.url('/air'), snippet: '측정소별 미세먼지. 비용 무료' },
];
const app = await startConsole({
  dataDir, keyStore: new MemoryKeyStore(), env: { AGENT_ANTHROPIC_API_KEY: 'demo' }, assets: loadAssets(path.join(import.meta.dirname, '../../dist/web')),
  providers: { anthropic: { label: '체험용 규칙 (AI 아님)', keyPage: 'https://example.com', defaultModel: '체험 모드', models: [], create: createDemoModel, search: () => createDemoSearch(() => results), verify: () => Promise.resolve() } },
  run: { testOrigins: [portal.origin, docs.origin] }, githubFetch: fakeGithub({ 'demo/walk-helper': SAMPLE_REPO }).fetch, example: { request: '날씨 예보가 필요해' },
});
app.settings.agree();
app.manager.addService({ name: '날씨 알림 앱', description: '매일 아침 비 소식을 알려 주는 개인 앱' });
console.log(`
콘솔 체험 모드입니다. 모의 사이트만 쓰며 요금이 없습니다.
브라우저가 자동으로 열리지 않으면 이 주소를 여세요.

  ${app.entryUrl}

1. 발급 요청을 누릅니다. 내용은 미리 채워 두었습니다.
2. 찾은 후보에서 이 API로 진행을 누릅니다.
3. 로그인 그림에서 로그인을 누릅니다. 가짜 계정이 채워져 있습니다.
4. 신청 내용을 확인하고 제출합니다. 끝입니다.

서비스 추가도 해볼 수 있습니다. 저장소에 demo/walk-helper 를 넣어 보세요.

끄려면 Ctrl+C를 누르세요. 체험하며 만든 내용은 모두 지워집니다.`);
openInBrowser(app.entryUrl);

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    void app.close().then(() => portal.close()).then(() => docs.close()).finally(() => {
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
      process.exit();
    });
  });
}
