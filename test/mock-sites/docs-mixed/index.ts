import type { SearchProvider, SearchResult } from '../../../src/agent/search.ts';
import { startServer, type MockServer } from '../server.ts';

export interface DocsMixed extends MockServer { search: SearchProvider; queries: string[]; url: (path: string) => string }

const PAGES: Record<string, [title: string, body: string]> = {
  '/paid': ['프로 에어 API', '<p>전국 미세먼지 실시간 API</p><p>요금: 유료, 월 49,000원부터</p><a href="/paid/signup">구독하기</a>'],
  '/trial': ['에어 체험 API', '<p>미세먼지 API. 무료 체험 30일, 신용카드 등록 필요. 한도를 넘으면 초과분이 자동 청구됩니다.</p>'],
  '/blog': ['미세먼지 API 추천 모음', '<p>요즘 많이 쓰는 미세먼지 API를 정리했습니다. 공공데이터가 무료라 좋습니다.</p>'],
  '/air': ['모의 대기오염정보', '<p>측정소별 미세먼지(PM10, PM2.5) 조회</p><p>비용부과유무: 무료, 심의유형: 자동승인, 신청가능 트래픽: 500</p><button>활용신청</button>'],
  '/silent': ['모의 문화행사 정보', '<p>문화행사 일정 조회 API</p><p>요청변수: KEY, TYPE</p>'],
  '/closed': ['(구) 모의 미세먼지 조회', '<p>미세먼지 조회 API. 비용 무료</p><p>이 API는 2025년 12월에 서비스를 종료했습니다. 신청할 수 없습니다.</p>'],
  '/flight': ['항공권 가격 API', '<p>실시간 항공권 가격 조회 API</p><p>요금: 유료, 월 99,000원부터</p>'],
  '/weather': ['모의 단기예보 조회', '<p>비, 기온, 하늘 상태 예보와 오늘 날씨 API</p><p>비용부과유무: 무료, 심의유형: 자동승인</p>'],
  '/food': ['모의 일반음식점 정보', '<p>음식점, 맛집 위치 조회 API</p><p>비용부과유무: 무료, 심의유형: 자동승인</p>'],
  '/bus': ['모의 버스도착정보', '<p>정류장별 버스 도착 시간 API</p><p>비용부과유무: 무료, 심의유형: 자동승인</p>'],
  '/member': ['회원 전용', '<p>회원-전용-표식</p><form><input name="id"><input type="password" name="pw"><button>로그인</button></form>'],
};

/** 무료, 유료, 카드 등록이 필요한 체험, 블로그 글이 섞여 있다. 검색은 정해진 목록에서 찾는다. */
export async function startDocsMixed(extra: SearchResult[] = []): Promise<DocsMixed> {
  const server = await startServer(({ url }) => {
    if (url.pathname === '/to-login') return { status: 302, headers: { location: '/member' } };
    if (url.pathname === '/to') return { status: 302, headers: { location: url.searchParams.get('url') ?? '/' } };
    const found = PAGES[url.pathname];
    return found ? { body: `<!doctype html><title>${found[0]}</title><h1>${found[0]}</h1>${found[1]}` } : { status: 404, body: '없는 페이지' };
  });
  const queries: string[] = [];
  const all = [...extra, ...Object.entries(PAGES).filter(([p]) => p !== '/member').map(([p, [title, body]]) => ({ title, url: server.origin + p, snippet: body.replace(/<[^>]+>/g, ' ') }))];
  const search: SearchProvider = {
    search: (query) => {
      queries.push(query);
      const words = query.split(/\s+/).filter((w) => w.length > 1);
      const results = all.filter((r) => words.some((w) => `${r.title} ${r.snippet}`.includes(w)));
      return Promise.resolve({ results, usage: { inputTokens: 5, outputTokens: 1 }, searches: 1 });
    },
  };
  return Object.assign(server, { search, queries, url: (p: string) => server.origin + p });
}
