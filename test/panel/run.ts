// 로그인 패널만 따로 시험한다. AI 모델을 부르지 않고, 신청도 하지 않는다.
//   npm run panel                    모의 사이트(보안문자 포함)
//   npm run panel -- --url <주소>    실제 사이트. 로그인 화면까지는 작업용 Chrome 창에서 직접 간다
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { checkAddress } from '../../src/browser/address.ts';
import { findLoginArea } from '../../src/browser/loginPanel.ts';
import { BrowserSession, originOf } from '../../src/browser/session.ts';
import { startServer, type LocalServer } from '../../src/server/index.ts';
import { LoginHub } from '../../src/server/loginHub.ts';
import { startCaptchaPortal } from '../mock-sites/portal-captcha/index.ts';
import type { Portal } from '../mock-sites/portal-basic/index.ts';
import { PANEL_ASSETS } from './page.ts';

const { values } = parseArgs({ options: { url: { type: 'string' } } });
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
let finished = false;
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-console-panel-'));
let [portal, session, server]: [Portal?, BrowserSession?, LocalServer?] = [];

try {
  if (values.url) {
    const checked = checkAddress(values.url);
    if (!checked.ok) throw new Error(checked.reason);
  } else {
    portal = await startCaptchaPortal();
    console.log(`모의 사이트로 시험합니다. 아래 가짜 계정을 쓰고, 보안문자는 패널에 보이는 글자를 넣으세요.\n  아이디: ${portal.user.id}\n  비밀번호: ${portal.user.password}`);
  }
  session = await BrowserSession.open({ profileDir, ...(process.env.TEST_CHROME_PATH ? { executablePath: process.env.TEST_CHROME_PATH } : {}) });
  const hub = new LoginHub(session);
  session.onDialog = (d) => {
    if (d.type === 'alert') hub.notify(d.message);
    // 로그인 화면으로 가는 확인창만 수락한다. 로그인한 뒤에는 아무것도 수락하지 않는다.
    return Promise.resolve({ accept: d.type === 'alert' || (d.type === 'confirm' && !finished) });
  };
  server = await startServer({ hub, assets: PANEL_ASSETS });
  await session.goto(values.url ?? `${portal?.origin}/apply`);
  console.log(`\n평소 쓰는 브라우저에서 이 주소를 여세요. 이 컴퓨터에서만 열립니다.\n  ${server.entryUrl}\n`);
  if (values.url) console.log('작업용 Chrome 창에서 로그인 화면까지 직접 이동하면, 로그인 영역이 위 주소에 나타납니다.');

  while ((await session.screen()) !== 'login') await sleep(500);
  const area = await findLoginArea(session.page);
  console.log(area ? '로그인 영역을 찾았습니다. 패널에서 로그인해 보세요.' : '로그인 영역을 찾지 못했습니다. 작업용 Chrome 창에서 로그인해 주세요. (이 결과를 알려 주세요)');
  const stop = new AbortController();
  const watched = (async () => {
    for (let clear = 0; clear < 2; ) {
      await sleep(500);
      if (stop.signal.aborted) return;
      clear = (await session?.screen().catch(() => 'login')) === 'normal' ? clear + 1 : 0;
    }
    finished = true;
    stop.abort();
  })();
  const result = await hub.handoff({ kind: 'login', id: randomUUID(), origin: originOf(session.url), mode: area ? 'panel' : 'window' }, stop.signal);
  stop.abort();
  await watched;
  console.log(result === 'done' ? '\n성공: 로그인이 끝난 것을 알아차렸습니다.' : '\n중단했습니다.');
  await sleep(1000);
} catch (error) {
  console.error(`오류: ${error instanceof Error ? error.message : '알 수 없는 오류'}`);
  process.exitCode = 1;
} finally {
  await server?.close();
  await session?.close().catch(() => {});
  await portal?.close();
  // 시험용 로그인 상태도 남기지 않는다.
  fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5 });
}
