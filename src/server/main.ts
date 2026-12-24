import fs from 'node:fs';
import path from 'node:path';
import { OsKeyStore } from '../secrets/keyStore.ts';
import { dataDir } from '../store/store.ts';
import { openInBrowser } from './open.ts';
import { loadAssets, startConsole } from './console.ts';

try {
  if (fs.existsSync('.env')) process.loadEnvFile('.env');
  const app = await startConsole({
    dataDir: dataDir(), keyStore: new OsKeyStore(), env: process.env,
    assets: loadAssets(path.join(import.meta.dirname, '../../dist/web')),
  });
  console.log(`\nAPI 콘솔을 켰습니다. 브라우저가 자동으로 열리지 않으면 이 주소를 여세요. 이 컴퓨터에서만 열립니다.\n\n  ${app.entryUrl}\n\n끄려면 Ctrl+C를 누르세요.`);
  openInBrowser(app.entryUrl);
  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      void app.close().finally(() => process.exit());
    });
  }
} catch (error) {
  console.error(`오류: ${error instanceof Error ? error.message : '알 수 없는 오류'}`);
  process.exitCode = 1;
}
