import readline from 'node:readline';

// 질문이 겹칠 수 있습니다(로그인 대기 중 확인창이 뜨는 경우 등). 가장 최근 질문이 먼저 답을 받습니다.
export function createUi() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const pending = [];
  let closed = false;

  rl.on('line', (line) => {
    pending.pop()?.resolve(line.trim());
    if (pending.length) process.stdout.write(pending.at(-1).prompt);
  });
  rl.on('close', () => {
    closed = true;
    while (pending.length) pending.pop().resolve(null);
  });

  const ask = (question) =>
    new Promise((resolve) => {
      if (closed) return resolve(null);
      const prompt = `${question}\n> `;
      pending.push({ prompt, resolve });
      process.stdout.write(prompt);
    });

  return {
    log: (msg) => console.log(msg),
    ask,
    // y를 직접 입력한 경우만 승인입니다. 빈 입력이나 입력 종료는 거절로 처리합니다.
    approve: async (title, details = []) => {
      const body = details.map((d) => `   ${d}`).join('\n');
      const answer = await ask(`\n✋ 승인 필요: ${title}${body ? `\n${body}` : ''}\n   진행할까요? (y/N)`);
      return /^(y|yes|네|예)$/i.test(answer ?? '');
    },
    handoff: (msg) => console.log(`\n🙋 직접 해주세요: ${msg}\n   끝나면 자동으로 이어서 진행합니다.`),
    close: () => rl.close(),
  };
}
