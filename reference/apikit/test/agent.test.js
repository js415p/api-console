import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { runAgent } from '../src/agent.js';
import { Browser } from '../src/browser.js';
import { redact } from '../src/guard.js';
import { findKeys, readEnv, writeEnv } from '../src/keys.js';
import { dataGoKr } from '../src/sites.js';

// 테스트용 가짜 키입니다.
const KEY = `${'aB3+dE6/gH9jK2mN5pQ8'.repeat(4)}rS1tU4==`;
const ENCODED = encodeURIComponent(KEY);

let server, base, host, submitted, apiCalls;
before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, base);
    const loggedIn = /sid=1/.test(req.headers.cookie ?? '');
    const html = (body) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><title>모의 포털</title>${body}`);
    const redirect = (to, headers = {}) => res.writeHead(302, { location: to, ...headers }).end();
    if (url.pathname === '/search') return html('<a href="/detail">기상청 단기예보</a><a href="http://evil.test/">외부</a>');
    if (url.pathname === '/detail') return html(`<h1>단기예보</h1><button onclick="if(confirm('로그인이 필요합니다'))location.href='/form'">활용신청</button>`);
    if (url.pathname === '/uim/login/') return html('<form action="/do-login"><input name=id><input type=password name=pw><button>로그인</button></form>');
    if (url.pathname === '/do-login') return redirect('/form', { 'set-cookie': 'sid=1; Path=/' });
    if (url.pathname === '/form') {
      if (!loggedIn) return redirect('/uim/login/');
      return html(`<form action="/submit"><label>활용목적<textarea name=purpose></textarea></label>
        <label><input type=checkbox name=agree>이용허락범위에 동의합니다</label><button>신청하기</button></form>`);
    }
    if (url.pathname === '/submit') {
      submitted.push(Object.fromEntries(url.searchParams));
      return html(`<p>Encoding ${ENCODED}</p><p>Decoding ${KEY}</p><p>hong@example.com 010-1234-5678</p>`);
    }
    if (url.pathname === '/api') {
      apiCalls.push(url.searchParams.get('serviceKey'));
      return res.end(`resultCode 00 ${url.searchParams.get('serviceKey')}`);
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  host = `127.0.0.1:${server.address().port}`;
  base = `http://${host}`;
});
after(() => server.close());

async function scenario({ approve, script }) {
  submitted = [];
  apiCalls = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apikit-'));
  const site = { ...dataGoKr, protocol: 'http:', hosts: [host], apiHosts: [host], loginUrl: /\/uim\/login\//, startUrl: () => `${base}/search` };
  const log = { approvals: [], handoffs: 0, sent: [] };
  let browser;
  const ui = {
    log() {},
    ask: async () => null,
    approve: async (title, details = []) => {
      log.approvals.push([title, ...details].join('\n'));
      return approve(title);
    },
    // 사람이 브라우저에서 직접 로그인하는 상황
    handoff: () => {
      log.handoffs++;
      setTimeout(async () => {
        await browser.page.fill('[name=pw]', 'human-secret-pw');
        await browser.page.click('button');
      }, 300);
    },
  };
  browser = await Browser.open({ site, ui, profileDir: path.join(dir, 'profile'), headless: true });
  const steps = [...script];
  const callModel = async ({ messages }) => {
    const all = JSON.stringify(messages);
    log.sent.push(all);
    const page = messages.at(-1).content.at(-1).text;
    const [name, input] = steps.shift();
    const resolved = { ...input };
    if (input.find) {
      resolved.ref = Number(page.split('\n').find((l) => /^\[\d+\]/.test(l) && l.includes(input.find))?.match(/\d+/)[0]);
      assert.ok(resolved.ref, `"${input.find}" 요소가 화면에 있어야 합니다:\n${page}`);
    }
    return { content: [{ type: 'tool_use', id: `t${steps.length}`, name, input: resolved }] };
  };
  const envFile = path.join(dir, '.env');
  try {
    const result = await runAgent({ site, query: '날씨', purpose: '테스트', envFile, envName: 'KEY', browser, ui, callModel, wait: { intervalMs: 150, timeoutMs: 15000 } });
    return { result, log, envFile, dir };
  } finally {
    await browser.close();
  }
}

const toForm = [
  ['click', { find: '기상청 단기예보' }],
  ['click', { find: '활용신청', reason: '신청서 열기' }],
  ['fill', { find: '활용목적', text: '날씨 앱 개발' }],
  ['check', { find: '동의', checked: true }],
];

test('로그인은 사람에게, 동의와 제출은 승인 후, 키는 모델에 노출되지 않는다', async () => {
  const { result, log, envFile, dir } = await scenario({
    approve: () => true,
    script: [
      ...toForm,
      ['click', { find: '신청하기', reason: '제출' }],
      ['save_key', {}],
      ['test_key', { endpoint: `${base}/api`, params: { serviceKey: 'x', nx: '55' } }],
      ['finish', { success: true, summary: 'ok' }],
    ],
  });
  assert.equal(result.success, true);
  assert.equal(log.handoffs, 1);
  assert.deepEqual(submitted, [{ purpose: '날씨 앱 개발', agree: 'on' }]);
  assert.equal(log.approvals.length, 4); // 활용신청, 사이트 확인창, 동의, 신청하기
  assert.match(log.approvals[3], /신청하기[\s\S]*활용목적.*날씨 앱 개발/);
  assert.equal(readEnv(envFile, 'KEY'), KEY);
  assert.equal(fs.statSync(envFile).mode & 0o777, 0o600);
  assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /^\.env$/m);
  assert.deepEqual(apiCalls, [KEY]);
  const sent = log.sent.join('');
  for (const secret of [KEY, ENCODED, 'human-secret-pw', 'hong@example.com', '010-1234-5678']) {
    assert.ok(!sent.includes(secret), `모델에 전달되면 안 됨: ${secret.slice(0, 12)}`);
  }
});

test('제출을 거절하면 신청되지 않는다', async () => {
  const { log } = await scenario({
    approve: (title) => !title.includes('신청하기'),
    script: [...toForm, ['click', { find: '신청하기', reason: '제출' }], ['finish', { success: false, summary: '거절' }]],
  });
  assert.deepEqual(submitted, []);
  assert.match(log.sent.at(-1), /사용자가 거절했습니다/);
});

test('동의를 거절하면 체크되지 않는다', async () => {
  const { log } = await scenario({
    approve: (title) => !title.includes('동의'),
    script: [...toForm, ['finish', { success: false, summary: '거절' }]],
  });
  assert.match(log.sent.at(-1), /선택 안 됨/);
});

test('허용되지 않은 주소로 이동하거나 키를 보내지 않는다', async () => {
  const { log } = await scenario({
    approve: () => true,
    script: [
      ['click', { find: '외부' }],
      ['goto', { url: `http://${host}@evil.test/` }],
      ['finish', { success: false, summary: '' }],
    ],
  });
  assert.equal(log.sent.at(-1).match(/거부됨: 허용된 사이트가 아닙니다/g).length, 2);
});

test('키 형식 인식과 가림', () => {
  const hex = 'a1b2c3d4'.repeat(8);
  assert.deepEqual(findKeys(dataGoKr, `Encoding ${ENCODED}\nDecoding ${KEY}`), [KEY]);
  assert.deepEqual(findKeys(dataGoKr, `인증키 ${hex}`), [hex]);
  assert.ok(!redact(`${hex} https://a.kr/x?serviceKey=${ENCODED}`).match(/a1b2c3d4|aB3/));
  const endpoint = 'https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getUltraSrtNcst';
  assert.equal(redact(endpoint), endpoint);
});

test('.env의 다른 값은 유지한다', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'apikit-')), '.env');
  fs.writeFileSync(file, '# 설정\nA=1\nKEY=old\nB=2\n');
  writeEnv(file, 'KEY', KEY);
  assert.equal(fs.readFileSync(file, 'utf8'), `# 설정\nA=1\nKEY="${KEY}"\nB=2\n`);
});
