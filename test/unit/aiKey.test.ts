import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AiSettings, type AiProvider } from '../../src/agent/aiSettings.ts';
import { ModelSetupError } from '../../src/agent/model.ts';
import { MemoryKeyStore } from '../flow/harness.ts';

const KEY = 'fake-user-key-1234567890';
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-console-ai-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function setup(verify: AiProvider['verify'] = () => Promise.resolve()) {
  const keys = new MemoryKeyStore();
  const made: { apiKey: string; model: string }[] = [];
  const provider: AiProvider = {
    label: '시험용', keyPage: 'https://example.com', defaultModel: 'model-a', verify,
    create: (o) => { made.push(o); return { next: () => Promise.reject(new Error('부르지 않음')) }; },
  };
  const open = (env: NodeJS.ProcessEnv = {}) => new AiSettings({ file: path.join(dir, 'settings.json'), keyStore: keys, env, providers: { anthropic: provider } });
  return { keys, made, open };
}

it('사용자의 키를 확인한 뒤 보안 저장소에만 넣고, 다시 켜도 쓴다', async () => {
  const { keys, made, open } = setup();
  await open().save({ provider: 'anthropic', apiKey: `  ${KEY}\n`, model: 'model-b' });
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
  await open().save({ provider: 'anthropic', apiKey: KEY });
  fail = true;
  await expect(open().save({ provider: 'anthropic', apiKey: 'wrong-key' })).rejects.toThrow('맞지 않습니다');
  expect([...keys.saved.values()]).toEqual([KEY]);
});

it('빈 값이나 공백, 줄바꿈이 섞인 키는 보내지도 않는다', async () => {
  let sent = 0;
  const { open } = setup(() => { sent++; return Promise.resolve(); });
  for (const apiKey of ['', '  ', 'a b', 'a\nb', '키키키']) await expect(open().save({ provider: 'anthropic', apiKey })).rejects.toThrow();
  expect(sent).toBe(0);
});

it('등록한 키를 .env보다 먼저 쓰고, 지우면 남지 않는다', async () => {
  const { keys, made, open } = setup();
  const env = { AGENT_ANTHROPIC_API_KEY: 'env-key', AGENT_MODEL: 'env-model' };
  expect(await open(env).connect()).toMatchObject({ source: 'env', model: 'env-model' });
  await open(env).save({ provider: 'anthropic', apiKey: KEY });
  expect(await open(env).connect()).toMatchObject({ source: 'user', model: 'model-a' });
  expect(made.map((m) => m.apiKey)).toEqual(['env-key', KEY]);
  await open().remove();
  expect(keys.saved.size).toBe(0);
  expect(await open().connect()).toBeNull();
});
