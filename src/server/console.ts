import fs from 'node:fs';
import path from 'node:path';
import { AiSettings, type Providers } from '../agent/aiSettings.ts';
import { Github } from '../agent/github.ts';
import { BrowserSession, type OpenOptions } from '../browser/session.ts';
import { JobManager, type JobManagerOptions } from '../jobs/manager.ts';
import type { KeyStore } from '../secrets/keyStore.ts';
import { UserError } from '../shared/errors.ts';
import type { ConsoleMessage } from '../shared/types.ts';
import { JsonStore } from '../store/store.ts';
import { ConsoleGateway } from './gateway.ts';
import { startServer, type Assets, type LocalServer, type MessageSource } from './index.ts';
import { LoginHub } from './loginHub.ts';
import { registerRoutes } from './routes.ts';

class ConsoleEvents implements MessageSource {
  readonly #viewers = new Set<(message: object) => void>();
  connect(send: (message: object) => void): () => void {
    this.#viewers.add(send);
    return () => this.#viewers.delete(send);
  }
  send(message: ConsoleMessage): void {
    for (const viewer of this.#viewers) viewer(message);
  }
}

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

/** 만들어 둔 화면 파일을 읽는다. 요청마다 경로를 해석하지 않으므로 폴더 밖의 파일이 나갈 수 없다. */
export function loadAssets(dir: string): Assets {
  if (!fs.existsSync(path.join(dir, 'index.html'))) throw new UserError('콘솔 화면 파일이 없습니다. npm run build를 먼저 실행해 주세요.');
  const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => fs.statSync(path.join(dir, f)).isFile());
  return new Map(files.map((file) => {
    const url = `/${file.split(path.sep).join('/')}`;
    return [url === '/index.html' ? '/' : url, { type: TYPES[path.extname(file)] ?? 'application/octet-stream', body: fs.readFileSync(path.join(dir, file)) }];
  }));
}

export interface ConsoleOptions {
  dataDir: string; assets: Assets; keyStore: KeyStore; env?: NodeJS.ProcessEnv; port?: number;
  browser?: Pick<OpenOptions, 'headless' | 'executablePath'>;
  run?: JobManagerOptions['run'];
  providers?: Providers;
  /** 시험과 체험에서 GitHub 대신 쓸 것 */
  githubFetch?: typeof fetch;
  /** 체험 모드에서 요청란에 미리 채워 둘 내용 */
  example?: { request: string };
}
export interface RunningConsole extends LocalServer { manager: JobManager; settings: AiSettings; browser: () => BrowserSession | null }

/** 콘솔 서버 하나를 조립한다. 실제 실행, 체험 모드, 테스트가 같은 것을 쓴다. */
export async function startConsole(options: ConsoleOptions): Promise<RunningConsole> {
  const { dataDir, keyStore, run } = options;
  const profileDir = path.join(dataDir, 'chrome-profile');
  const settings = new AiSettings({
    file: path.join(dataDir, 'settings.json'), keyStore, ...(options.env ? { env: options.env } : {}), ...(options.providers ? { providers: options.providers } : {}),
  });

  // 작업용 Chrome은 처음 필요할 때 열고, 사용자가 닫았으면 다시 연다.
  let session: BrowserSession | null = null;
  const openBrowser = async () => (session?.isOpen ? session : (session = await BrowserSession.open({ profileDir, hidden: true, ...options.browser })));
  const closeBrowser = async () => {
    await session?.close().catch(() => {});
    session = null;
  };
  const opened = () => {
    if (!session) throw new UserError('작업용 Chrome이 열려 있지 않습니다.', 'browser', 409);
    return session;
  };
  const connectAi = async () => {
    const ai = await settings.connect();
    if (!ai) throw new UserError('등록한 AI 키가 없습니다. 설정에서 등록해 주세요.', 'no_ai_key', 409);
    return ai;
  };

  const events = new ConsoleEvents();
  const hub = new LoginHub(opened);
  const gateway = new ConsoleGateway(hub, { show: async () => opened().show(), hide: async () => opened().hide() });
  const github = new Github({ keyStore, fetch: options.githubFetch });
  const manager = new JobManager({
    github,
    store: new JsonStore(path.join(dataDir, 'state.json')), keyStore, gateway, model: async () => (await connectAi()).client, search: async () => (await connectAi()).search, browser: openBrowser,
    run: { panel: true, ...run },
    onChange: (job) => {
      events.send({ type: 'job.updated', job });
      events.send({ type: 'connections.updated', serviceId: job.serviceId });
    },
    onLog: (jobId, line) => events.send({ type: 'job.log', jobId, line }),
  });
  const server = await startServer({
    hub, assets: options.assets, sources: [events], port: options.port ?? 0,
    routes: (app) => registerRoutes(app, {
      manager, gateway, settings, github, testOrigins: run?.testOrigins,
      bringToFront: async () => opened().show(),
      example: options.example,
      logout: async () => {
        await closeBrowser();
        fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5 });
      },
    }),
  });
  return {
    ...server, manager, settings, browser: () => session,
    close: async () => {
      await manager.shutdown();
      await server.close();
      await closeBrowser();
    },
  };
}
