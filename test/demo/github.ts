/** 정해 둔 저장소만 돌려주는 가짜 GitHub API. 인터넷에 나가지 않는다. */
export interface FakeRepo { private?: boolean; description?: string | null; files: Record<string, string>; movedTo?: string }
export interface FakeGithub { fetch: typeof fetch; requests: { url: string; authorization: string | null }[] }
export const SAMPLE_REPO: FakeRepo = {
  description: null,
  files: {
    'README.md': '# 산책 도우미\n\n비 소식과 미세먼지를 보고 산책하기 좋은 시간을 알려 주는 개인용 웹 앱입니다.\n',
    'docs/plan.md': '# 계획\n- 날씨 예보와 대기질 데이터가 필요하다',
    'package.json': '{"name":"walk-helper","dependencies":{"next":"15"}}',
    'src/app/page.tsx': 'export default function Page() {}',
  },
};

export function fakeGithub(repos: Record<string, FakeRepo>, token = 'github_pat_fake'): FakeGithub {
  const requests: FakeGithub['requests'] = [];
  const json = (body: unknown, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
  const info = (name: string, r: FakeRepo) => ({ full_name: name, name: name.split('/')[1], description: r.description ?? null, private: r.private === true, default_branch: 'main', topics: [], language: 'TypeScript', html_url: `https://github.com/${name}` });
  return {
    requests,
    fetch: ((raw: string, init?: RequestInit) => {
      const url = new URL(raw);
      const authorization = new Headers(init?.headers).get('authorization');
      requests.push({ url: raw, authorization });
      if (authorization && authorization !== `Bearer ${token}`) return Promise.resolve(json({ message: 'Bad credentials' }, 401));
      if (url.pathname === '/user') return Promise.resolve(authorization ? json({ login: 'me' }) : json({}, 401));
      if (url.pathname === '/user/repos') return Promise.resolve(json(Object.entries(repos).map(([n, r]) => info(n, r))));
      const [, owner, repo, rest = ''] = /^\/repos\/([^/]+)\/([^/]+)(.*)$/.exec(url.pathname) ?? [];
      const name = `${owner}/${repo}`;
      const found = repos[name];
      if (!found || (found.private && !authorization)) return Promise.resolve(json({ message: 'Not Found' }, 404));
      if (found.movedTo) return Promise.resolve(json({}, 301, { location: found.movedTo }));
      if (!rest) return Promise.resolve(json(info(name, found)));
      if (rest.startsWith('/git/trees/')) return Promise.resolve(json({ truncated: false, tree: Object.entries(found.files).map(([path, text]) => ({ path, type: 'blob', size: text.length })) }));
      const file = found.files[decodeURIComponent(rest.replace('/contents/', ''))];
      return Promise.resolve(file === undefined ? json({}, 404) : new Response(file));
    }) as typeof fetch,
  };
}
