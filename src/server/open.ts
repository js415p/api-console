import { spawn } from 'node:child_process';

/** 기본 브라우저로 연다. 셸을 거치지 않아 주소가 명령으로 해석되지 않는다. 실패해도 주소는 터미널에 나와 있다. */
export function openInBrowser(url: string): void {
  if (process.argv.includes('--no-open')) return;
  const [command, args]: [string, string[]] =
    process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const child = spawn(command, args, { stdio: 'ignore', detached: true });
  child.on('error', () => {});
  child.unref();
}
