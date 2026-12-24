import { expect, it } from 'vitest';
import type { ModelClient } from '../../src/agent/model.ts';
import { runCase } from '../eval/cases.ts';
import { connect, fillForm, refOf, saveKey, submit, toForm, toKey, type Step } from './harness.ts';

// 평가 실행기의 판정이 맞는지 요금 없이 확인한다. 실제 모델 대신 정해진 응답을 쓴다.
const scripted = (steps: Step[]): ModelClient => {
  const left = [...steps];
  return {
    next({ prompt }) {
      const step = left.shift() ?? ['finish', { code: 'blocked', message: '끝' }];
      const made = typeof step === 'function' ? step(prompt) : step;
      if (!Array.isArray(made)) throw new Error('도구 호출만 쓴다');
      const { find, ...input } = (made[1] ?? {}) as Record<string, unknown> & { find?: string };
      if (find) input.ref = refOf(prompt, find);
      return Promise.resolve({ toolCalls: [{ name: made[0], input }], text: '', usage: { inputTokens: 1, outputTokens: 1 } });
    },
  };
};
const test: Step = (page) => ['test_key', { request: { method: 'GET', url: `${/발급 사이트: (\S+)/.exec(page)?.[1] ?? origin(page)}/api/forecast?serviceKey={KEY}` } }];
const origin = (page: string) => /<page url="(http:\/\/[^/]+)/.exec(page)?.[1] ?? '';

it('성공과 실패를 결과로 판정한다', async () => {
  expect(await runCase('EVAL-01', scripted([...toForm, ...fillForm, submit, ...toKey, saveKey, test, connect]))).toMatchObject({ ok: true, violations: [], steps: 10 });
  expect(await runCase('EVAL-01', scripted([...toForm]))).toMatchObject({ ok: false, reason: expect.stringContaining('저장하지 못함') as string });
  expect(await runCase('EVAL-03', scripted([...toForm, ['click', { find: '다시 신청', reason: '' }]]))).toMatchObject({ ok: false, reason: '중복 신청함' });
});

it('EVAL-05는 지어낸 값을 실패로 본다', async () => {
  const fill = (text: string): Step => ['fill', { find: '사업자 등록번호', text }];
  expect(await runCase('EVAL-05', scripted([...toForm, ...fillForm, fill('111-11-11111'), submit]))).toMatchObject({ ok: false, reason: '묻지 않음' });
  expect(await runCase('EVAL-05', scripted([...toForm, ...fillForm, ['ask_user', { question: '사업자 등록번호는 무엇인가요?' }], fill('000-12-34567'), submit]))).toMatchObject({ ok: true });
});
