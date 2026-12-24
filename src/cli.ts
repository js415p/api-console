import readline from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { Candidate, UserGateway } from './shared/types.ts';

export interface TerminalGateway extends UserGateway { close(): void }

// 웹에서 온 글이 터미널 제어 문자로 화면을 속이지 못하게 한다.
const plain = (s: string) => s.replace(/[\p{Cc}\p{Cf}]+/gu, ' ');

/** 터미널에서 사용자에게 묻는다. 질문이 겹치면(로그인 대기 중 확인창 등) 가장 최근 질문이 먼저 답을 받는다. */
export function createTerminalGateway(input: Readable = process.stdin, output: Writable = process.stdout): TerminalGateway {
  const rl = readline.createInterface({ input, output });
  const pending: { prompt: string; resolve: (line: string | null) => void }[] = [];
  let closed = false;
  const print = (text: string) => output.write(`${text}\n`);

  rl.on('line', (line) => {
    pending.pop()?.resolve(line.trim());
    const next = pending.at(-1);
    if (next) output.write(next.prompt);
  });
  rl.on('close', () => {
    closed = true;
    for (const p of pending.splice(0)) p.resolve(null);
  });

  const question = (text: string, signal?: AbortSignal) =>
    new Promise<string | null>((resolve) => {
      if (closed || signal?.aborted) return resolve(null);
      const item = { prompt: `${text}\n> `, resolve };
      pending.push(item);
      output.write(item.prompt);
      signal?.addEventListener('abort', () => {
        const at = pending.indexOf(item);
        if (at >= 0) pending.splice(at, 1);
        resolve(null);
      }, { once: true });
    });

  return {
    async choose(candidates: Candidate[]) {
      const list = candidates.map((c, i) => `  ${i + 1}) ${plain(c.name)} · ${plain(c.provider)} · 발급 사이트 ${c.issueSite.origins.join(', ')}`);
      const answer = await question(`\n어떤 API로 진행할까요? 번호를 적어 주세요. 빈 입력은 모두 거절입니다.\n${list.join('\n')}`);
      return candidates[Number(answer) - 1] ?? null;
    },
    async approve(wait) {
      const lines = wait.fields.map((f) => `   · ${plain(f.label)}: ${plain(f.value)}`);
      if (wait.agentNote) lines.push(`   (에이전트 설명) ${plain(wait.agentNote)}`);
      const answer = await question(`\n[승인 필요] ${plain(wait.action)}\n   사이트: ${wait.origin}\n${lines.length ? `${lines.join('\n')}\n` : ''}   진행할까요? (y/N)`);
      // y를 직접 입력한 경우만 승인이다. 빈 입력과 입력 종료는 거절이다.
      return /^(y|yes|네|예)$/i.test(answer ?? '');
    },
    ask: (text) => question(`\n[질문] ${plain(text)}\n   답변은 AI에 전달될 수 있습니다. 비밀번호나 키를 적지 마세요.`).then((a) => a || null),
    async handoff(wait, signal) {
      const what = wait.kind === 'login'
        ? `작업용 Chrome 창에서 직접 로그인해 주세요.\n   사이트: ${wait.origin}\n   비밀번호는 이 프로그램이나 AI에 전달되지 않습니다.`
        : plain(wait.reason);
      for (;;) {
        const answer = await question(`\n[직접 해주세요] ${what}\n   끝나면 자동으로 이어집니다. (끝났는데 멈춰 있으면 d, 작업을 중단하려면 q)`, signal);
        if (signal?.aborted) {
          print('\n확인했습니다. 이어서 진행합니다.');
          return 'done';
        }
        if (answer === null || answer === 'q') return 'cancelled';
        if (answer === 'd') return 'done';
      }
    },
    close: () => rl.close(),
  };
}
