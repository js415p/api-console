import { SecretVault } from '../secrets/vault.ts';
import type { Recommendation } from '../shared/types.ts';
import { withRetry } from './ask.ts';
import { costOnPage } from './cost.ts';
import { sameName } from './discover.ts';
import { addUsage, modelReplySchema, type ModelClient, type Usage } from './model.ts';
import { decide } from './policy.ts';
import { recommendPrompt } from './prompt.ts';
import { fromWeb } from './render.ts';
import { listResults, type SearchProvider } from './search.ts';
import { RECOMMEND_INPUT, recommendTools, TOOL_INPUTS } from './tools.ts';

const MAX_STEPS = 6;
const MAX_ITEMS = 3;

export interface RecommendOptions {
  service: { name: string; description: string };
  /** 이미 연결했거나 사용자가 숨긴 API 이름 */
  exclude: readonly string[];
  model: ModelClient; search: SearchProvider;
  retryMs?: number | undefined; signal?: AbortSignal;
}

/** 서비스 설명으로 API를 추천한다. 브라우저를 쓰지 않으며, 자세한 확인은 발급을 요청한 뒤에 한다. */
export async function recommend({ service, exclude, model, search, retryMs, signal = new AbortController().signal }: RecommendOptions): Promise<{ items: Recommendation[]; usage: Usage }> {
  const ctx = { vault: new SecretVault(), phase: 'discover' as const };
  const found = new Map<string, string>();   // 검색에 실제로 나온 주소와 글
  const done: string[] = [];
  let usage: Usage = { inputTokens: 0, outputTokens: 0 };
  let result = '';
  for (let step = 0; step < MAX_STEPS; step++) {
    const { system, prompt } = recommendPrompt({ service, exclude, done, result });
    const reply = await withRetry(async () => modelReplySchema.parse(await model.next({ system, prompt, tools: recommendTools() }, signal)), { signal, retryMs });
    usage = addUsage(usage, reply.usage);
    if (reply.refused) return { items: [], usage };
    const [use] = reply.toolCalls;
    if (use?.name === 'search_web') {
      const query = TOOL_INPUTS.search_web.safeParse(use.input);
      if (!query.success) { result = '검색어 형식이 맞지 않습니다.'; continue; }
      const { verdict, reason } = decide({ phase: 'discover', screen: 'normal', pageUrl: 'about:blank', issueSite: null, docOrigins: [], formTouched: false, fields: [], call: { tool: 'search_web', query: query.data.query } });
      if (verdict !== 'allow') { result = `거부됨: ${reason}`; continue; }
      const reply = await withRetry(() => search.search(query.data.query, signal), { signal, retryMs });
      usage = addUsage(usage, { ...reply.usage, searches: reply.searches });
      for (const r of reply.results) found.set(r.url, `${r.title}\n${r.snippet}`);
      done.push(`search_web "${query.data.query}"`);
      result = `<page url="search-results">\n${fromWeb(listResults(reply.results), ctx)}\n</page>`;
      continue;
    }
    const parsed = use?.name === 'recommend' ? RECOMMEND_INPUT.safeParse(use.input) : null;
    if (!parsed?.success) { result = 'search_web으로 찾거나 recommend로 추천하세요. 형식을 지켜 주세요.'; continue; }
    const items: Recommendation[] = [];
    for (const { name, provider, reason, url, cost } of parsed.data.items) {
      const text = found.get(url);
      // 검색에 없던 주소는 지어낸 것일 수 있다.
      if (text === undefined || cost !== 'free' || costOnPage(text) === 'paid') continue;
      if ([...exclude, ...items.map((i) => i.name)].some((n) => sameName(n, name))) continue;
      items.push({ name, provider, reason, url });
    }
    return { items: items.slice(0, MAX_ITEMS), usage };
  }
  return { items: [], usage };
}
