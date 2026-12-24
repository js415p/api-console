import type { ModelClient } from '../../src/agent/model.ts';
import type { SearchProvider, SearchResult } from '../../src/agent/search.ts';

/** 모의 사이트에서만 통하는 간단한 규칙. AI가 아니며, 콘솔 화면을 요금 없이 체험하고 시험할 때 쓴다. */
export function createDemoModel(): ModelClient {
  const decide = (system: string, prompt: string, tools: string[]): [string, Record<string, unknown>] => {
    const phase = /현재 단계: (\w+)/.exec(system)?.[1];
    const page = prompt.slice(prompt.lastIndexOf('현재 화면:'));
    const ref = (kind: string, name: string) => Number(new RegExp(`^\\[(\\d+)\\] ${kind} "${name}`, 'm').exec(page)?.[1] ?? 0);
    const result = /방금 결과: (.*)/.exec(prompt)?.[1] ?? '';
    if (/거절/.test(result) || /\(사용자가 거절\)/.test(page)) return ['finish', { code: 'user_rejected', message: '승인하지 않아 신청을 멈췄습니다.' }];

    if (tools.includes('describe_service')) return ['describe_service', { name: /^# (.+)$/m.exec(prompt)?.[1] ?? '내 서비스', description: /^# .+\n+([^\n#=]+)/m.exec(prompt)?.[1] ?? '저장소에서 읽은 서비스입니다.' }];
    if (phase === 'goal') return ['set_goal', { goal: /요청: (.*)/.exec(system)?.[1] ?? '날씨 예보', assumptions: '전국 예보면 충분하다고 가정' }];
    if (phase === 'discover') {
      const found = /\n\d+\. 모의 단기예보\n +(\S+)/.exec(prompt)?.[1];
      const url = /<page url="([^"]+)" title="[^"]*단기예보/.exec(page)?.[1];
      if (url) return ['propose_candidates', { candidates: [{ name: '모의 단기예보', provider: '모의 기관', docsUrl: url, issueUrl: url, cost: 'free', quota: '하루 10,000건', approval: 'auto', reason: '시간대별 날씨 예보를 줍니다', evidenceUrls: [url] }] }];
      if (found) return ['open_url', { url: found }];
      if (!/지금까지 한 일/.test(prompt) || /set_goal[^\n]*$/.test(prompt.split('\n\n')[0] ?? '')) return ['search_web', { query: '날씨 예보 공공 API' }];
      return ['finish', { code: 'no_free_api', message: '체험 모드에는 모의 단기예보만 있습니다. 날씨 예보를 요청해 보세요.' }];
    }
    if (!phase) {
      const hit = [...prompt.matchAll(/\n\d+\. (모의 [^\n]+)\n +(\S+)/g)];
      if (!hit.length) return ['search_web', { query: '모의 날씨 예보 대기오염정보' }];
      return ['recommend', { items: hit.map(([, name, url]) => ({ name, provider: '모의 기관', reason: `서비스에서 ${name?.replace('모의 ', '')} 내용을 보여줄 수 있습니다`, url, cost: 'free' })) }];
    }
    if (phase === 'apply') {
      if (/신청 완료|이미 활용신청|신청 접수/.test(page)) return ['go_retrieve', { reason: '신청이 끝났습니다' }];
      const purpose = /\[(\d+)\] 입력 textarea "활용목적" 값=""/.exec(page)?.[1];
      if (purpose) return ['fill', { ref: Number(purpose), text: /활용 목적: (.*)/.exec(system)?.[1] ?? '개인 개발' }];
      const agree = /\[(\d+)\] 체크 "[^"]*" 선택 안 됨/.exec(page)?.[1];
      if (agree) return ['set_checked', { ref: Number(agree), checked: true }];
      if (ref('버튼', '신청하기')) return ['click', { ref: ref('버튼', '신청하기'), reason: '작성한 신청서를 제출합니다' }];
      if (ref('버튼', '활용신청')) return ['click', { ref: ref('버튼', '활용신청'), reason: '신청서를 엽니다' }];
    }
    if (phase === 'retrieve') {
      const secret = /\(Decoding\) (\[SECRET_\d+\])/.exec(page)?.[1];
      if (secret) return ['save_key', { secretRef: secret, envName: /환경변수 이름: (\S+)/.exec(system)?.[1] }];
      if (/승인 대기/.test(page)) return ['finish', { code: 'provider_review', message: '제공기관의 승인을 기다리는 중입니다.' }];
      for (const name of ['모의 단기예보', '마이페이지']) if (ref('링크', name)) return ['click', { ref: ref('링크', name), reason: '키를 찾습니다' }];
      const origin = /발급 사이트: ([^\s,]+)/.exec(system)?.[1];
      return ['open_url', { url: `${origin}/my` }];
    }
    if (phase === 'verify') {
      if (/판정: 성공/.test(prompt)) return ['finish', { code: 'connected', message: '키를 받아 테스트 호출까지 성공했습니다.' }];
      if (/판정: /.test(prompt)) return ['finish', { code: 'key_saved_test_pending', message: '키를 저장했습니다. 아직 활성화되지 않은 것 같습니다.' }];
      const origin = /발급 사이트: ([^\s,]+)/.exec(system)?.[1];
      return ['test_key', { request: { method: 'GET', url: `${origin}/api/forecast?serviceKey={KEY}&nx=55` } }];
    }
    return ['finish', { code: 'blocked', message: '체험 모드에서는 모의 사이트의 정해진 화면만 다룰 수 있습니다.' }];
  };
  return {
    next: ({ system, prompt, tools }) => {
      const [name, input] = decide(system, prompt, tools.map((t) => t.name));
      return Promise.resolve({ toolCalls: [{ name, input }], text: '', usage: { inputTokens: Math.round(prompt.length / 2), outputTokens: 40 } });
    },
  };
}

/** 정해 둔 목록만 돌려주는 가짜 검색. 인터넷에 나가지 않는다. */
export const createDemoSearch = (results: () => SearchResult[]): SearchProvider => ({
  search: () => Promise.resolve({ results: results(), usage: { inputTokens: 200, outputTokens: 20 }, searches: 1 }),
});
