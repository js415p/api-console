import readline from 'node:readline';
import { Writable, type Readable } from 'node:stream';
import type { Candidate, UserGateway } from './shared/types.ts';

export interface TerminalGateway extends UserGateway {
  /** 에이전트와 상관없이 프로그램이 직접 묻는다 */
  confirm(question: string): Promise<boolean>;
  prompt(question: string): Promise<string | null>;
  /** 입력한 글자를 화면에 보여주지 않는다 */
  secret(question: string): Promise<string | null>;
  /** Ctrl+C를 누르면 부른다 */
  onInterrupt: (() => void) | undefined;
  close(): void;
}

// 웹에서 온 글이 터미널 제어 문자로 화면을 속이지 못하게 한다.
const plain = (s: string) => s.replace(/[\p{Cc}\p{Cf}]+/gu, ' ');

const COST = { free: '무료', free_tier_no_card: '무료 한도 있음(카드 불필요)', paid: '유료', unknown: '비용 확인 안 됨' } as const;

/** 터미널에서 사용자에게 묻는다. 질문이 겹치면(로그인 대기 중 확인창 등) 가장 최근 질문이 먼저 답을 받는다. */
export function createTerminalGateway(input: Readable = process.stdin, output: Writable = process.stdout): TerminalGateway {
  // readline이 되비추는 글자만 가릴 수 있게 중간에 하나를 둔다.
  let muted = false;
  const echo = new Writable({
    write(chunk: Buffer | string, _encoding, done) {
      if (!muted) output.write(chunk);
      done();
    },
  });
  const tty = output as Partial<NodeJS.WriteStream>;
  Object.defineProperty(echo, 'columns', { get: () => tty.columns });
  const rl = readline.createInterface({ input, output: echo, terminal: tty.isTTY === true, historySize: 0 });
  const pending: { prompt: string; resolve: (line: string | null) => void }[] = [];
  let closed = false;
  const print = (text: string) => output.write(`${text}\n`);

  rl.on('line', (line) => {
    pending.pop()?.resolve(line.trim());
    const next = pending.at(-1);
    if (next) output.write(next.prompt);
  });
  rl.on('SIGINT', () => {
    if (gateway.onInterrupt) gateway.onInterrupt();
    else rl.close();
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

  const yes = (answer: string | null) => /^(y|yes|네|예)$/i.test(answer ?? '');
  const gateway: TerminalGateway = {
    onInterrupt: undefined,
    confirm: async (text) => yes(await question(`\n${text} (y/N)`)),
    prompt: (text) => question(`\n${text}`),
    async secret(text) {
      const answer = question(`\n${text}\n   (입력해도 화면에 보이지 않습니다)`);
      muted = true;
      try {
        return await answer;
      } finally {
        muted = false;
        output.write('\n');
      }
    },
    async choose(candidates: Candidate[]) {
      const list = candidates.map((c, i) => `  ${i + 1}) ${plain(c.name)} · ${plain(c.provider)} · ${COST[c.cost]} · 한도 ${plain(c.quota ?? '확인 안 됨')} · ${c.approval === 'auto' ? '자동 승인' : c.approval === 'manual' ? '담당자 심사' : '승인 방식 확인 안 됨'}\n     ${plain(c.reason)}\n     공식 문서 ${c.docsUrl}\n     발급 사이트 ${c.issueSite.origins.join(', ')}`);
      const answer = await question(`\n어떤 API로 진행할까요? 번호를 적어 주세요. 빈 입력은 모두 거절입니다.\n고른 API의 발급 사이트에서만 입력하고 신청하며, 받은 키는 같은 기관의 API로 한 번 보내 확인합니다.\n${list.join('\n')}`);
      return candidates[Number(answer) - 1] ?? null;
    },
    async approve(wait, signal) {
      const lines = wait.fields.map((f) => `   · ${plain(f.label)}: ${plain(f.value)}`);
      if (wait.consents?.length) lines.unshift(`   ★ 함께 동의하는 항목: ${wait.consents.map(plain).join(' / ')}`);
      if (wait.agentNote) lines.push(`   (에이전트 설명) ${plain(wait.agentNote)}`);
      const answer = await question(`\n[승인 필요] ${plain(wait.action)}\n   사이트: ${wait.origin}\n${lines.length ? `${lines.join('\n')}\n` : ''}   진행할까요? (y/N)`, signal);
      // y를 직접 입력한 경우만 승인이다. 빈 입력과 입력 종료는 거절이다.
      return yes(answer);
    },
    ask: (text) => question(`\n[질문] ${plain(text)}\n   답변은 AI에 전달될 수 있습니다. 비밀번호나 키를 적지 마세요.`).then((a) => a || null),
    async handoff(wait, signal) {
      const what = wait.kind === 'login'
        ? `작업용 Chrome 창에서 직접 로그인해 주세요.\n   사이트: ${wait.origin}\n   비밀번호는 이 프로그램이나 AI에 전달되지 않습니다.${wait.warning ? `\n   ⚠ ${wait.warning}` : ''}`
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
    notify: (text) => { print(`\n사이트 알림: ${plain(text)}`); },
    close: () => rl.close(),
  };
  return gateway;
}
