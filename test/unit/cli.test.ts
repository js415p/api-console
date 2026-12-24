import { PassThrough } from 'node:stream';
import { expect, it } from 'vitest';
import { createTerminalGateway } from '../../src/terminal.ts';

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

it('키 입력은 화면에 보이지 않고, 그다음 입력은 다시 보인다', async () => {
  const [input, output] = [new PassThrough(), new PassThrough()];
  Object.assign(output, { isTTY: true, columns: 80 });
  let text = '';
  output.on('data', (d: Buffer) => { text += d.toString(); });
  const gateway = createTerminalGateway(input, output);
  const secret = gateway.secret('키를 넣어 주세요');
  input.write('fake-secret\r');
  expect(await secret).toBe('fake-secret');
  const next = gateway.ask('소속은?');
  input.write('visible\r');
  expect(await next).toBe('visible');
  gateway.close();
  expect(text).toContain('키를 넣어 주세요');
  expect(text).toContain('visible');
  expect(text).not.toMatch(/fake|secret/);
});
