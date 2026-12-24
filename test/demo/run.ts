// 모의 사이트와 정해진 순서로 M2 흐름을 눈으로 확인한다. 실제 AI 모델과 실제 사이트를 쓰지 않아 요금이 없다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runJob } from '../../src/agent/loop.ts';
import type { ModelClient } from '../../src/agent/model.ts';
import { BrowserSession } from '../../src/browser/session.ts';
import { createTerminalGateway } from '../../src/cli.ts';
import { OsKeyStore } from '../../src/secrets/keyStore.ts';
import { startCaptchaPortal } from '../mock-sites/portal-captcha/index.ts';

type Move = (page: string) => [string, Record<string, unknown>];
const ref = (page: string, name: string) => Number(new RegExp(`^\\[(\\d+)\\][^"\\n]*"${name}`, 'm').exec(page)?.[1] ?? 0);
const click = (name: string, reason: string): Move => (p) => ['click', { ref: ref(p, name), reason }];

const portal = await startCaptchaPortal();
const moves: Move[] = [
  click('활용신청', '신청서를 엽니다'),
  (p) => ['fill', { ref: ref(p, '활용목적'), text: '개인 날씨 알림 앱 개발' }],
  (p) => ['set_checked', { ref: ref(p, '이용허락범위'), checked: true }],
  click('신청하기', '작성한 신청서를 제출합니다'),
  () => ['go_retrieve', { reason: '신청 완료' }],
  click('마이페이지', '키를 찾습니다'),
  click('모의 단기예보', '키를 확인합니다'),
  (p) => ['save_key', { secretRef: /\(Decoding\) (\[SECRET_\d+\])/.exec(p)?.[1], envName: 'DEMO_API_KEY' }],
  () => ['test_key', { request: { method: 'GET', url: `${portal.origin}/api/forecast?serviceKey={KEY}` } }],
  () => ['finish', { code: 'connected', message: '키를 받아 테스트까지 마쳤습니다.' }],
];
const model: ModelClient = {
  next({ messages }) {
    const page = (messages.at(-1)?.content ?? []).map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    // 거절 등으로 순서가 어긋나면 더 진행하지 않는다.
    const move = moves.shift();
    let [name, input] = move ? move(page) : ['finish', {}];
    if (!move || input.ref === 0) [name, input] = ['finish', { code: 'user_rejected', message: '정해진 순서대로 진행할 수 없어 끝냈습니다.' }];
    return Promise.resolve({ content: [{ type: 'tool_use', id: String(moves.length), name, input }], usage: { inputTokens: 0, outputTokens: 0 } });
  },
};

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-console-demo-'));
const gateway = createTerminalGateway();
const keyStore = new OsKeyStore();
let browser: BrowserSession | undefined;
try {
  console.log(`모의 사이트로 연습합니다. 로그인 화면이 나오면 아래 가짜 계정을 쓰세요.\n  아이디: ${portal.user.id}\n  비밀번호: ${portal.user.password}`);
  browser = await BrowserSession.open({ profileDir, ...(process.env.TEST_CHROME_PATH ? { executablePath: process.env.TEST_CHROME_PATH, headless: true } : {}) });
  const docsUrl = portal.docsUrl;
  const outcome = await runJob({
    request: '서울 날씨', purpose: '개인 날씨 알림 앱 개발', envName: 'DEMO_API_KEY', browser, gateway, model, keyStore, testOrigins: [portal.origin],
    candidate: {
      name: '모의 단기예보', provider: '모의 기관', docsUrl, issueSite: { name: '모의 포털', origins: [portal.origin] },
      cost: 'free', quota: null, approval: 'auto', reason: '연습', evidenceUrls: [docsUrl],
    },
    log: (e) => console.log(`  · [${e.phase}] ${e.event}${e.target ? ` ${e.target}` : ''}${e.verdict ? ` → ${e.verdict}` : ''}${e.result ? ` → ${e.result}` : ''}`),
  });
  console.log(`\n결과: ${outcome.code} · ${outcome.message}`);
  if (outcome.keyRef) {
    console.log(`운영체제 보안 저장소 확인: ${(await keyStore.read(outcome.keyRef)) === portal.key ? '저장한 키가 일치합니다' : '키가 다릅니다'}`);
    await keyStore.delete(outcome.keyRef);
    console.log('연습용 키를 지웠습니다.');
  }
} catch (error) {
  console.error(`오류: ${error instanceof Error ? error.message : '알 수 없는 오류'}`);
  process.exitCode = 1;
} finally {
  gateway.close();
  await browser?.close().catch(() => {});
  await portal.close();
  fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5 });
}
