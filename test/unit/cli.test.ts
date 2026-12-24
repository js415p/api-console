import { PassThrough } from 'node:stream';
import { expect, it } from 'vitest';
import { createTerminalGateway } from '../../src/cli.ts';

const open = () => {
  const [input, output] = [new PassThrough(), new PassThrough()];
  let text = '';
  output.on('data', (d: Buffer) => { text += d.toString(); });
  return { input, gateway: createTerminalGateway(input, output), seen: () => text };
};
const wait = { kind: 'approval', id: '1', action: '"신청" 누르기', origin: 'https://a.kr', fields: [{ label: '목적', value: '앱\u001b[2J개발' }] } as const;

it('y를 입력한 경우만 승인이고, 빈 입력과 입력 종료는 거절이다', async () => {
  const { input, gateway, seen } = open();
  for (const [line, expected] of [['y', true], ['', false], ['yy', false], ['예', true]] as const) {
    const answer = gateway.approve({ ...wait, fields: [...wait.fields] });
    input.write(`${line}\n`);
    expect(await answer, line).toBe(expected);
  }
  expect(seen()).toContain('https://a.kr');
  expect(seen()).not.toContain('\u001b[2J개발');
  const last = gateway.approve({ ...wait, fields: [] });
  input.end();
  expect(await last).toBe(false);
});

it('로그인 완료가 감지되면 입력 대기를 정리하고, 다음 입력은 다음 질문이 받는다', async () => {
  const { input, gateway } = open();
  const stop = new AbortController();
  const login = gateway.handoff({ kind: 'login', id: '1', origin: 'https://a.kr', mode: 'window' }, stop.signal);
  stop.abort();
  expect(await login).toBe('done');
  const next = gateway.approve({ ...wait, fields: [] });
  input.write('y\n');
  expect(await next).toBe(true);
  gateway.close();
});
