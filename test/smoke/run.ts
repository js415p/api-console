// 이 운영체제에서 실제 콘솔이 켜지는지 본다. AI 모델과 발급 사이트는 부르지 않는다. 먼저 npm run build가 필요하다.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { OsKeyStore } from '../../src/secrets/keyStore.ts';

const root = path.join(import.meta.dirname, '../..');
const mac = process.platform === 'darwin';

function check(ok: boolean, what: string) {
  if (!ok) throw new Error(what);
  console.log(`확인: ${what}`);
}

/** 가짜 값을 넣었다 지운다. 값은 출력하지 않는다. */
async function keyStore() {
  const [store, ref, value] = [new OsKeyStore(), `smoke-${randomUUID()}`, randomUUID()];
  try {
    await store.save(ref, value);
    check((await store.read(ref)) === value, '보안 저장소에 넣고 읽기');
  } finally {
    await store.delete(ref);
  }
  check((await store.read(ref)) === null, '보안 저장소에서 지우기');
}

async function startConsole() {
  // macOS는 더블클릭용 파일로 켠다. 묶음으로 끌 수 있게 새 프로세스 그룹을 만든다.
  const child = mac
    ? spawn('./start.command', { cwd: root, detached: true })
    : spawn(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', 'src/server/main.ts', '--no-open'], { cwd: root });
  try {
    const entry = await new Promise<string>((resolve, reject) => {
      let text = '';
      const timer = setTimeout(() => reject(new Error('콘솔이 60초 안에 켜지지 않음')), 60_000);
      const read = (chunk: Buffer) => {
        text += chunk.toString();
        const url = /http:\/\/127\.0\.0\.1:\d+\/\S+(?=\s)/.exec(text)?.[0];
        if (!url) return;
        clearTimeout(timer);
        resolve(url);
      };
      child.stdout.on('data', read);
      child.stderr.on('data', read);
      child.on('error', reject);
      child.on('exit', (code) => reject(new Error(`콘솔이 바로 꺼짐 (${code}): ${text.replace(/token=\S+/g, 'token=…').slice(-500)}`)));
    });
    const { origin } = new URL(entry);
    check((await fetch(`${origin}/api/services`)).status === 403, '토큰 없는 요청 거절');
    const first = await fetch(entry, { redirect: 'manual' });
    const cookie = first.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    check(cookie !== '', '첫 접속에서 쿠키 받기');
    check((await fetch(`${origin}/api/settings`, { headers: { cookie } })).status === 200, '접속한 뒤 설정 읽기');
    const page = await fetch(origin, { headers: { cookie } });
    check(page.ok && (await page.text()).includes('<div id="root"'), '콘솔 화면 받기');
  } finally {
    child.removeAllListeners('exit');
    if (mac && child.pid) process.kill(-child.pid, 'SIGTERM');
    else child.kill();
  }
}

try {
  await keyStore();
  await startConsole();
  process.exit(0);
} catch (error) {
  console.error(`실패: ${error instanceof Error ? error.message : '알 수 없는 오류'}`);
  process.exit(1);
}
