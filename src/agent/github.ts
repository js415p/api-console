import { z } from 'zod';
import type { KeyStore } from '../secrets/keyStore.ts';
import { UserError } from '../shared/errors.ts';
import type { RepoChoice } from '../shared/types.ts';

// GitHub 저장소를 읽기만 한다. 공개 저장소는 주소만으로, 비공개 저장소는 사용자가 만든 읽기 전용 토큰으로 읽는다.

const API = 'https://api.github.com'; // 토큰이 나가는 주소. 설정으로 바꿀 수 없다
const TOKEN_REF = 'github-token';
const [MAX_DOCS, MAX_MANIFESTS, MAX_CHARS, MAX_PATHS] = [5, 2, 8000, 200];

const repoSchema = z.object({ full_name: z.string(), name: z.string(), description: z.string().nullable(), private: z.boolean(), default_branch: z.string() });
const treeSchema = z.object({ tree: z.array(z.object({ path: z.string(), type: z.string(), size: z.number().optional() })) });

export interface RepoContent {
  fullName: string; name: string; about: string; private: boolean;
  files: { path: string; text: string }[];
  paths: string[];
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;

/** 주소나 owner/repo를 owner/repo로 바꾼다. */
export function parseRepo(raw: string): string {
  const text = raw.trim();
  const linked = /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/|git@github\.com:)([^?#]+)/i.exec(text)?.[1];
  const path = linked ?? (/^[^/\s:@]+\/[^/\s:@]+$/.test(text) ? text : '');
  const name = path.split('/').slice(0, 2).join('/').replace(/\.git$/, '');
  if (!NAME.test(name)) throw new UserError('GitHub 저장소 주소를 적어 주세요. 예: https://github.com/내아이디/내프로젝트');
  return name;
}

const SKIP = /(^|\/)(node_modules|vendor|dist|build|out|coverage|\.git|\.next|\.venv|venv|__pycache__|fixtures?|third_party)\//i;
const PRIVATE_FILE = /(^|\/)\.env|secret|credential|password|token|\.(pem|key|p12|pfx)$/i;
const NOT_ABOUT = /(^|\/)(changelog|license|licence|contributing|code_of_conduct|security|authors|history|pull_request_template)[^/]*$/i;
const ABOUT = /readme|about|overview|intro|spec|requirement|plan|prd|design|기획|소개|개요|요구|계획/i;
const MANIFEST = /(^|\/)(package\.json|pyproject\.toml|requirements\.txt|pubspec\.yaml|build\.gradle(\.kts)?|pom\.xml|go\.mod|cargo\.toml|composer\.json|gemfile|app\.json)$/i;
const depth = (path: string) => path.split('/').length;

/** 이 프로젝트가 무엇인지 알려 줄 파일을 고른다. 루트 README가 먼저다. */
function choose(paths: readonly string[]): string[] {
  const rank = (p: string) => (/^readme\.mdx?$/i.test(p) ? 0 : ABOUT.test(p) ? 10 : 20) + depth(p);
  const docs = paths.filter((p) => /\.mdx?$/i.test(p) && depth(p) <= 3 && !NOT_ABOUT.test(p) && !p.startsWith('.')).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const manifests = paths.filter((p) => MANIFEST.test(p) && depth(p) <= 3).sort((a, b) => depth(a) - depth(b));
  return [...docs.slice(0, MAX_DOCS), ...manifests.slice(0, MAX_MANIFESTS)];
}

export class Github {
  readonly #keys: KeyStore;
  readonly #fetch: typeof fetch;

  constructor(options: { keyStore: KeyStore; fetch?: typeof fetch | undefined }) {
    this.#keys = options.keyStore;
    this.#fetch = options.fetch ?? fetch;
  }

  async connected(): Promise<boolean> {
    return (await this.#keys.read(TOKEN_REF)) !== null;
  }

  /** 확인에 성공한 토큰만 저장한다. */
  async connect(raw: string): Promise<void> {
    const token = raw.replace(/\p{Cf}/gu, '').trim();
    if (!/^(github_pat_|gh[pousr]_)[A-Za-z0-9_]+$/.test(token)) throw new UserError('GitHub 토큰의 모양이 아닙니다. github_pat_로 시작하는 값을 넣어 주세요.');
    await this.#get('/user', token);
    await this.#keys.save(TOKEN_REF, token);
  }

  async disconnect(): Promise<void> {
    await this.#keys.delete(TOKEN_REF);
  }

  /** 연결한 계정이 볼 수 있는 저장소. 최근에 바뀐 것부터 */
  async list(): Promise<RepoChoice[]> {
    const token = await this.#keys.read(TOKEN_REF);
    if (!token) return [];
    const found = z.array(repoSchema).parse(await (await this.#get('/user/repos?per_page=100&sort=pushed', token)).json());
    return found.map((r) => ({ fullName: r.full_name, private: r.private }));
  }

  async read(name: string): Promise<RepoContent> {
    const token = await this.#keys.read(TOKEN_REF);
    const repo = repoSchema.parse(await (await this.#get(`/repos/${name}`, token)).json());
    const base = `/repos/${repo.full_name}`;
    const tree = await this.#get(`${base}/git/trees/${encodeURIComponent(repo.default_branch)}?recursive=1`, token, [404, 409]); // 빈 저장소
    const entries = tree.ok ? treeSchema.parse(await tree.json()).tree : [];
    const usable = entries.filter((e) => e.type === 'blob' && !SKIP.test(e.path) && !PRIVATE_FILE.test(e.path));
    const files: RepoContent['files'] = [];
    for (const path of choose(usable.filter((e) => (e.size ?? 0) < 300_000).map((e) => e.path))) {
      const response = await this.#get(`${base}/contents/${path.split('/').map(encodeURIComponent).join('/')}`, token, [403, 404], 'application/vnd.github.raw+json');
      if (response.ok) files.push({ path, text: (await response.text()).slice(0, MAX_CHARS) });
    }
    const paths = usable.map((e) => e.path).filter((p) => depth(p) <= 4).slice(0, MAX_PATHS);
    return { fullName: repo.full_name, name: repo.name, about: repo.description ?? '', private: repo.private, files, paths };
  }

  async #get(path: string, token: string | null, allowed: readonly number[] = [], accept = 'application/vnd.github+json'): Promise<Response> {
    let url = `${API}${path}`;
    for (let hop = 0; hop < 3; hop++) {
      const response = await this.#fetch(url, {
        redirect: 'manual', signal: AbortSignal.timeout(20_000),
        headers: { accept, 'user-agent': 'api-console', 'x-github-api-version': '2022-11-28', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      }).catch(() => { throw new UserError('GitHub에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.', 'network', 502); });
      if (response.ok || allowed.includes(response.status)) return response;
      const next = [301, 302, 307, 308].includes(response.status) ? response.headers.get('location') : null;
      if (next) {
        // 이름이 바뀐 저장소. 토큰이 다른 곳으로 따라가지 않게 GitHub API 안에서만 옮긴다.
        if (!URL.canParse(next, API) || new URL(next, API).origin !== API) break;
        url = new URL(next, API).href;
        continue;
      }
      if (response.status === 401) throw new UserError('GitHub 토큰이 맞지 않거나 기한이 지났습니다. 새 토큰을 만들어 다시 연결해 주세요.', 'github_token', 401);
      if (response.status === 404) throw new UserError(token ? '저장소를 찾을 수 없습니다. 주소가 맞는지, 토큰을 만들 때 이 저장소를 골랐는지 확인해 주세요.' : '저장소를 찾을 수 없습니다. 비공개 저장소라면 GitHub를 먼저 연결해 주세요.', 'repo_not_found', 404);
      if (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0') throw new UserError('GitHub 조회 한도를 다 썼습니다. 한 시간 안에 다시 되며, GitHub를 연결하면 한도가 늘어납니다.', 'github_limit', 429);
      break;
    }
    throw new UserError('GitHub에서 저장소를 읽지 못했습니다.', 'github', 502);
  }
}
