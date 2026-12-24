import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AiSettings, type AiProvider } from '../../src/agent/aiSettings.ts';
import { ModelSetupError } from '../../src/agent/model.ts';
import { MemoryKeyStore } from '../flow/harness.ts';

const KEY = 'sk-ant-fake-1234567890';
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-console-ai-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function setup(verify: AiProvider['verify'] = () => Promise.resolve()) {
  const keys = new MemoryKeyStore();
  const made: { apiKey: string; model: string }[] = [];
  const fake = (model: string): AiProvider => ({
    label: '시험용', keyPage: 'https://example.com', defaultModel: model, models: [{ id: model, label: '기본' }, { id: 'model-z', label: '다른 것' }], verify,
    search: () => ({ search: () => Promise.reject(new Error('부르지 않음')) }),
    create: (o) => { made.push(o); return { next: () => Promise.reject(new Error('부르지 않음')) }; },
  });
  const open = (env: NodeJS.ProcessEnv = {}) => new AiSettings({ file: path.join(dir, 'settings.json'), keyStore: keys, env, providers: { anthropic: fake('model-a'), openai: fake('model-o'), gemini: fake('model-g') } });
  return { keys, made, open };
}

it('사용자의 키를 확인한 뒤 보안 저장소에만 넣고, 다시 켜도 쓴다', async () => {
  const { keys, made, open } = setup();
  await open().save({ apiKey: `  ${KEY}\n`, model: 'model-b' });
  expect([...keys.saved.values()]).toEqual([KEY]);
  for (const f of fs.readdirSync(dir)) expect(fs.readFileSync(path.join(dir, f), 'utf8')).not.toContain(KEY);
  const connected = await open().connect();
  expect(connected).toMatchObject({ provider: 'anthropic', model: 'model-b', source: 'user' });
  expect(made).toEqual([{ apiKey: KEY, model: 'model-b' }]);
  expect(JSON.stringify(connected)).not.toContain(KEY);
});

it('확인에 실패한 키는 저장하지 않고 기존 키를 유지한다', async () => {
  let fail = false;
  const { keys, open } = setup(() => (fail ? Promise.reject(new ModelSetupError('키가 맞지 않습니다')) : Promise.resolve()));
  await open().save({ apiKey: KEY });
  fail = true;
  await expect(open().save({ apiKey: 'sk-ant-wrong' })).rejects.toThrow('맞지 않습니다');
  expect([...keys.saved.values()]).toEqual([KEY]);
});

it('빈 값이나 공백, 줄바꿈이 섞인 키는 보내지도 않는다', async () => {
  let sent = 0;
  const { open } = setup(() => { sent++; return Promise.resolve(); });
  for (const apiKey of ['', '  ', 'sk-ant-a b', 'sk-ant-a\nb', 'sk-ant-키', 'unknown-key']) await expect(open().save({ apiKey })).rejects.toThrow();
  expect(sent).toBe(0);
});

it('등록한 키를 .env보다 먼저 쓰고, 지우면 남지 않는다', async () => {
  const { keys, made, open } = setup();
  const env = { AGENT_ANTHROPIC_API_KEY: 'env-key', AGENT_MODEL: 'env-model' };
  expect(await open(env).connect()).toMatchObject({ source: 'env', model: 'env-model' });
  await open(env).save({ apiKey: KEY });
  expect(await open(env).connect()).toMatchObject({ source: 'user', model: 'model-a' });
  expect(made.map((m) => m.apiKey)).toEqual(['env-key', KEY]);
  await open().remove();
  expect(keys.saved.size).toBe(0);
  expect(await open().connect()).toBeNull();
});

it('키 앞글자로 제공사를 구분하고, 바꾸면 모델도 바뀌며 이전 키를 남기지 않는다', async () => {
  const { keys, open } = setup();
  await open().save({ apiKey: KEY, model: 'model-b' });
  await open().save({ apiKey: `${KEY}2`, model: '' });
  expect(await open().connect()).toMatchObject({ provider: 'anthropic', model: 'model-b' }); // 키만 바꾸면 모델은 그대로
  await open().save({ apiKey: 'sk-proj-fake', model: '' });
  expect(await open().connect()).toMatchObject({ provider: 'openai', model: 'model-o' });
  expect([...keys.saved.values()]).toEqual(['sk-proj-fake']);
});

it('키를 다시 넣지 않고 목록에 있는 모델로 바꾸고, 확인에 실패하면 그대로 둔다', async () => {
  let fail = false;
  const { made, open } = setup(() => (fail ? Promise.reject(new ModelSetupError('쓸 수 없는 모델')) : Promise.resolve()));
  await expect(open().changeModel('model-z')).rejects.toThrow('등록한 키');
  await open().save({ apiKey: KEY });
  await open().changeModel('model-z');
  await open().connect();
  expect(made.at(-1)).toEqual({ apiKey: KEY, model: 'model-z' });
  expect(await open().status()).toMatchObject({ model: 'model-z', models: [{ id: 'model-a' }, { id: 'model-z' }] });
  await expect(open().changeModel('아무 이름')).rejects.toThrow('목록');
  fail = true;
  await expect(open().changeModel('model-a')).rejects.toThrow('쓸 수 없는');
  expect(await open().status()).toMatchObject({ model: 'model-z' });
});

it('따옴표, 변수 이름, 보이지 않는 글자가 함께 붙어도 키만 꺼낸다', async () => {
  const { keys, open } = setup();
  for (const pasted of ['"sk-proj-fake"', 'OPENAI_API_KEY=sk-proj-fake', "export OPENAI_API_KEY = 'sk-proj-fake'", 'Bearer sk-proj-fake', '\u200bsk-proj-fake\ufeff', '“sk-proj-fake”', 'API 키: sk-proj-fake']) {
    await open().save({ apiKey: pasted });
    expect([...keys.saved.values()], pasted).toEqual(['sk-proj-fake']);
    await open().remove();
  }
});

it('맞는 키인데 쓸 수 없는 제공사면 키 모양이 틀렸다고 하지 않는다', async () => {
  const none = new AiSettings({ file: path.join(dir, 'settings.json'), keyStore: new MemoryKeyStore(), providers: {} });
  await expect(none.save({ apiKey: 'sk-proj-fake' })).rejects.toThrow('체험 모드');
  await expect(none.save({ apiKey: 'org-abc' })).rejects.toThrow('sk-로 시작');
});

it('Gemini 키는 새 형식과 옛 형식을 모두 알아본다', async () => {
  const { keys, open } = setup();
  for (const key of ['AQ.Ab8fake', 'AIzaFake']) {
    await open().save({ apiKey: `GEMINI_API_KEY=${key}` });
    expect(await open().connect()).toMatchObject({ provider: 'gemini', model: 'model-g' });
    expect([...keys.saved.values()]).toEqual([key]);
  }
  expect(await open({ AGENT_GEMINI_API_KEY: 'AQ.x', AGENT_MODEL: 'gpt-x' }).status()).toMatchObject({ registered: true });
});

it('.env의 OpenAI 키도 쓰고, 남아 있는 Claude 모델 이름은 무시한다', async () => {
  const { open } = setup();
  expect(await open({ AGENT_OPENAI_API_KEY: 'sk-x', AGENT_MODEL: 'claude-sonnet-5-5' }).connect()).toMatchObject({ provider: 'openai', model: 'model-o', source: 'env' });
  expect(await open({ AGENT_OPENAI_API_KEY: 'sk-x', AGENT_MODEL: 'gpt-x' }).connect()).toMatchObject({ model: 'gpt-x' });
});
