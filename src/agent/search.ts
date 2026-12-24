import type { Usage } from './model.ts';

export interface SearchResult { url: string; title: string; snippet: string }
export interface SearchReply { results: SearchResult[]; usage: Usage; searches: number }

/** 웹 검색. 검색 엔진 화면을 자동 조작하지 않고 검색 API만 쓴다. */
export interface SearchProvider {
  search(query: string, signal?: AbortSignal): Promise<SearchReply>;
}

export const MAX_RESULTS = 10;

export const listResults = (results: readonly SearchResult[]) =>
  results.slice(0, MAX_RESULTS).map((r, i) => `${i + 1}. ${r.title.slice(0, 200)}\n   ${r.url}${r.snippet ? `\n   ${r.snippet.slice(0, 500)}` : ''}`).join('\n') || '(결과 없음)';
