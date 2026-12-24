import { MAX_RESULTS, type SearchProvider } from './search.ts';

// 웹 검색을 쓸 수 없는 제공사(Gemini 무료 등급)를 위한 목록. 2026-12-24에 공식 페이지에서 이름과 비용을 확인했다.
// 여기 적힌 내용은 단서일 뿐이다. 후보로 내려면 에이전트가 페이지를 직접 열고, 비용은 cost.ts가 다시 확인한다.

export interface CatalogEntry { title: string; url: string; about: string; words: string }
const entry = (id: number, title: string, about: string, words: string): CatalogEntry => ({ title, url: `https://www.data.go.kr/data/${id}/openapi.do`, about: `${about} (공공데이터포털, 비용 무료)`, words });

export const CATALOG: readonly CatalogEntry[] = [
  entry(15084084, '기상청 단기예보 조회서비스', '전국 5km 격자의 현재 날씨와 글피까지의 시간대별 예보', '날씨 비 눈 우산 기온 온도 강수 습도 바람 예보 오늘 내일 실황'),
  entry(15059468, '기상청 중기예보 조회서비스', '단기예보 이후 11일 뒤까지의 날씨 전망과 기온', '날씨 주간 다음주 장기 기온 전망'),
  entry(15085288, '기상청 생활기상지수 조회서비스', '자외선지수와 대기정체지수', '자외선 건강 야외 지수 날씨'),
  entry(15073861, '한국환경공단 에어코리아 대기오염정보', '측정소별, 시도별 실시간 미세먼지와 대기질 예보', '미세먼지 초미세먼지 공기 대기질 오존 대기오염 산책 환기'),
  entry(15109350, '한국환경공단 대기오염 예보정보', '대기질 예보와 초미세먼지 주간예보', '미세먼지 예보 주간 공기 대기질'),
  entry(15012690, '한국천문연구원 특일 정보', '공휴일, 국경일, 기념일, 24절기', '공휴일 휴일 달력 일정 기념일 절기 캘린더'),
  entry(15012688, '한국천문연구원 출몰시각 정보', '지역별 해와 달이 뜨고 지는 시각', '일출 일몰 해 달 월출 노을 산책'),
  entry(15098530, '국토교통부 TAGO 버스도착정보', '정류소별 버스 도착 예정 시간', '버스 도착 정류장 정류소 교통 언제 출근'),
  entry(15098534, '국토교통부 TAGO 버스정류소정보', '버스 정류소 이름, 번호, 위치 조회', '버스 정류장 정류소 위치 교통 근처'),
  entry(15101578, '한국관광공사 국문 관광정보 서비스', '전국 관광지, 행사, 숙박과 사진', '관광 여행 행사 축제 숙박 명소 사진 문화 음식점 맛집'),
  entry(15101933, '한국관광공사 고캠핑 정보 조회서비스', '전국 야영장의 위치와 편의시설', '캠핑 야영장 여행 휴양'),
  entry(15101974, '한국관광공사 두루누비 정보 서비스', '전국 걷기 여행길 코스와 GPX 정보', '걷기 산책 둘레길 트레킹 코스 등산 러닝'),
  entry(15012005, '소상공인시장진흥공단 상가(상권)정보', '전국 상가의 상호, 업종, 주소, 좌표', '음식점 맛집 식당 카페 가게 상가 상권 매장 주변'),
  entry(15126469, '국토교통부 아파트 매매 실거래가', '지역과 계약월별 아파트 매매 신고 가격', '부동산 아파트 집값 실거래가 매매 시세'),
  entry(15127578, '식품의약품안전처 식품영양성분DB정보', '식품별 열량과 영양성분', '칼로리 영양 음식 식단 다이어트 식품 탄수화물 단백질'),
  entry(15000576, '국립중앙의료원 전국 약국 정보 조회 서비스', '운영 중인 약국의 위치와 시간', '약국 약 의료 주말 심야'),
  entry(15000736, '국립중앙의료원 전국 병·의원 찾기 서비스', '지역과 진료과목별 병의원', '병원 의원 진료 의료 주말 소아과'),
  entry(15000563, '국립중앙의료원 전국 응급의료기관 정보 조회 서비스', '응급실 위치와 실시간 병상', '응급실 응급 병상 병원 의료'),
];

/** 두 글자씩 끊어 비교한다. 조사나 띄어쓰기가 달라도 찾는다. */
const pairs = (text: string) => {
  const plain = text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
  return new Set(plain.split(' ').flatMap((w) => (w.length === 1 ? [w] : Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2)))));
};

export function createCatalogSearch(): SearchProvider {
  const index = CATALOG.map((c) => ({ c, all: pairs(`${c.title} ${c.about} ${c.words}`), title: pairs(c.title) }));
  return {
    search: (query) => {
      const asked = [...pairs(query)];
      const ranked = index
        .map(({ c, all, title }) => ({ c, score: asked.filter((p) => all.has(p)).length + asked.filter((p) => title.has(p)).length * 0.5 }))
        .sort((a, b) => b.score - a.score);
      const hits = ranked.filter((r) => r.score > 0);
      const results = (hits.length ? hits : ranked).slice(0, MAX_RESULTS).map(({ c }) => ({ url: c.url, title: c.title, snippet: c.about }));
      return Promise.resolve({ results, usage: { inputTokens: 0, outputTokens: 0 }, searches: 0 });
    },
  };
}
