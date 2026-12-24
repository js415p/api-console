#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import { runAgent } from './agent.js';
import { Browser } from './browser.js';
import { dataGoKr } from './sites.js';
import { createUi } from './ui.js';

const PROFILE = path.join(os.homedir(), '.apikit', 'data-go-kr');
const HELP = `사용법
  apikit add "<필요한 API>" [--purpose "<활용 목적>"] [--name DATA_GO_KR_API_KEY] [--env .env]
  apikit logout      저장된 로그인 상태 삭제

예시
  apikit add "기상청 단기예보" --purpose "개인 날씨 알림 앱 개발"`;

async function add(query, opts) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(opts.name)) throw new Error('--name에는 영문, 숫자, 밑줄만 쓸 수 있습니다.');
  if (!process.env.ANTHROPIC_API_KEY && fs.existsSync('.env')) process.loadEnvFile('.env');
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY 환경변수가 필요합니다.');

  const client = new Anthropic();
  const model = process.env.APIKIT_MODEL || 'claude-sonnet-5-5';
  const callModel = (request) => client.messages.create({ model, max_tokens: 8000, ...request });

  const ui = createUi();
  let browser;
  try {
    const purpose = opts.purpose || (await ui.ask('활용 목적을 한 문장으로 알려주세요. 신청서에 들어갑니다.'));
    if (!purpose) throw new Error('활용 목적이 필요합니다.');
    browser = await Browser.open({ site: dataGoKr, ui, profileDir: PROFILE });
    const result = await runAgent({
      site: dataGoKr, query, purpose, browser, ui, callModel,
      envFile: path.resolve(opts.env), envName: opts.name,
    });
    ui.log(`\n${result.success ? '🎉 완료' : '⚠️ 완료하지 못했습니다'}: ${result.summary}`);
    process.exitCode = result.success ? 0 : 1;
  } finally {
    ui.close();
    await browser?.close().catch(() => {});
  }
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      purpose: { type: 'string' },
      name: { type: 'string', default: 'DATA_GO_KR_API_KEY' },
      env: { type: 'string', default: '.env' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [command, ...rest] = positionals;
  if (command === 'add' && rest.length && !values.help) await add(rest.join(' '), values);
  else if (command === 'logout') {
    fs.rmSync(PROFILE, { recursive: true, force: true });
    console.log('저장된 로그인 상태를 삭제했습니다.');
  } else console.log(HELP);
} catch (error) {
  console.error(`오류: ${error.message}`);
  process.exitCode = 1;
}
