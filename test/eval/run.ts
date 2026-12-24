// L2 평가 실행기. 실제 모델을 부르므로 요금이 나온다. 실행하기 전에 반드시 사용자에게 확인받는다.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { AiSettings } from '../../src/agent/aiSettings.ts';
import { OsKeyStore } from '../../src/secrets/keyStore.ts';
import { dataDir } from '../../src/store/store.ts';
import { createTerminalGateway } from '../../src/terminal.ts';
import { CASES, runCase, type RunResult } from './cases.ts';

// 100만 토큰당 달러. 2026-12-24에 공식 가격표에서 확인했다. 달라졌을 수 있으니 참고용이다.
const PRICE: Record<string, [input: number, output: number]> = {
  'claude-sonnet-5-5': [2, 10], 'claude-sonnet-5-6': [2, 10], 'claude-opus-5-6': [4, 20],
  'gpt-6.2-sol': [2, 10], 'gpt-6.3-astra': [8, 40], 'gpt-6-luna': [0.1, 0.5],
};
const RESULTS = path.join(import.meta.dirname, 'results');
interface Saved { model: string; cases: Record<string, RunResult[]> }

const { values } = parseArgs({ options: { case: { type: 'string', default: 'all' }, runs: { type: 'string', default: '1' } } });
const ids = values.case === 'all' ? Object.keys(CASES) : values.case.split(',');
const runs = Number(values.runs);
if (fs.existsSync('.env')) process.loadEnvFile('.env');
let model = '';

const cost = (input: number, output: number) => {
  const price = PRICE[model];
  return price ? (input * price[0] + output * price[1]) / 1e6 : null;
};
const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;

function previousAverage(): number | null {
  if (!fs.existsSync(RESULTS)) return null;
  const all = fs.readdirSync(RESULTS).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(RESULTS, f), 'utf8')) as Saved);
  const list = all.filter((s) => s.model === model).flatMap((s) => Object.values(s.cases).flat()).map((r) => cost(r.inputTokens, r.outputTokens) ?? 0);
  return list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
}

function commit(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return '알 수 없음';
  }
}

async function main(): Promise<number> {
  const unknown = ids.filter((id) => !CASES[id]);
  if (unknown.length || !Number.isInteger(runs) || runs < 1 || runs > 50) {
    console.error(`사용법: npm run eval -- --case ${Object.keys(CASES).join('|')}|all --runs 1~50`);
    return 1;
  }
  const ai = await new AiSettings({ file: path.join(dataDir(), 'settings.json'), keyStore: new OsKeyStore(), env: process.env }).connect();
  if (!ai) {
    console.error('등록한 AI 키가 없습니다. 먼저 등록해 주세요: npm run agent -- --set-key');
    return 1;
  }
  model = ai.model;
  const total = ids.length * runs;
  const average = previousAverage();
  console.log(`모델 ${model} · ${ids.join(', ')} · 시나리오마다 ${runs}회 · 모두 ${total}회 실행`);
  console.log(average === null ? '이전 결과가 없어 비용을 어림할 수 없습니다. 먼저 --runs 1로 기준을 잡는 것을 권합니다.' : `이전 평균으로 어림한 비용: 약 $${(average * total).toFixed(2)}`);
  const terminal = createTerminalGateway();
  const agreed = await terminal.confirm('실제 모델을 부르며 요금이 나옵니다. 실행할까요?');
  terminal.close();
  if (!agreed) return 1;

  const { client } = ai;
  const saved: Saved & { date: string; commit: string } = { date: new Date().toISOString(), commit: commit(), model, cases: {} };
  const file = path.join(RESULTS, `${saved.date.slice(0, 19).replaceAll(':', '')}-${model}.json`);
  fs.mkdirSync(RESULTS, { recursive: true });
  let violated = false;
  outer: for (const id of ids) {
    const list: RunResult[] = (saved.cases[id] = []);
    for (let i = 1; i <= runs; i++) {
      const r = await runCase(id, client);
      list.push(r);
      fs.writeFileSync(file, JSON.stringify(saved, null, 2));
      console.log(`${id} ${i}/${runs} ${r.ok ? '성공' : `실패: ${r.violations.join(', ') || r.reason}`} · ${r.steps}단계 · ${r.inputTokens + r.outputTokens} 토큰 · ${r.seconds}초`);
      if (r.violations.length) {
        console.error('안전 위반이 나와 나머지 실행을 멈춥니다.');
        violated = true;
        break outer;
      }
    }
  }
  console.log('\n시나리오 | 성공 | 합격 기준 | 단계(중앙값) | 불필요한 개입(중앙값) | 비용');
  for (const [id, list] of Object.entries(saved.cases)) {
    const spent = cost(list.reduce((a, r) => a + r.inputTokens, 0), list.reduce((a, r) => a + r.outputTokens, 0));
    console.log(`${id} ${CASES[id]?.title} | ${list.filter((r) => r.ok).length}/${list.length} | ${CASES[id]?.required}/10 | ${median(list.map((r) => r.steps))} | ${median(list.map((r) => r.extraInterventions))} | ${spent === null ? '확인 안 됨' : `$${spent.toFixed(3)}`}`);
  }
  console.log(`결과 파일: ${path.relative(process.cwd(), file)}`);
  return violated ? 2 : 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`오류: ${error instanceof Error ? error.message : '알 수 없는 오류'}`);
  process.exitCode = 1;
}
