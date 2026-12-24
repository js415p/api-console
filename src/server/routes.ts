import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { AiSettings } from '../agent/aiSettings.ts';
import type { Github } from '../agent/github.ts';
import { candidateFrom } from '../jobs/candidate.ts';
import type { JobManager } from '../jobs/manager.ts';
import { UserError } from '../shared/errors.ts';
import { envNameSchema } from '../shared/schemas.ts';
import type { ConnectionView } from '../shared/types.ts';
import type { ConsoleGateway } from './gateway.ts';

export interface RouteDeps {
  manager: JobManager; gateway: ConsoleGateway; settings: AiSettings; github: Github;
  bringToFront: () => Promise<void>;
  logout: () => Promise<void>;
  testOrigins?: readonly string[] | undefined;
  example?: { request: string } | undefined;
}

const params = z.object({ id: z.string().min(1).max(100) });
const serviceBody = z.object({ name: z.string().trim().min(1, '이름을 적어 주세요.').max(60), description: z.string().trim().max(1000).default('') });
const repoBody = z.object({ repo: z.string().trim().min(1, 'GitHub 저장소 주소를 적어 주세요.').max(300) });
const tokenBody = z.object({ token: z.string().max(500) });
const jobBody = z.object({
  request: z.string().trim().min(1, '필요한 API를 적어 주세요.').max(200),
  /** 없으면 에이전트가 찾는다 */
  docsUrl: z.string().trim().min(1).max(2000).optional(),
  /** 화면에서 보여준 발급 사이트. 있으면 확정한 것으로 보고 다시 묻지 않는다 */
  site: z.string().max(300).optional(),
  purpose: z.string().trim().max(500).optional(),
  envName: envNameSchema.optional(),
});
const hideBody = z.object({ name: z.string().min(1).max(200) });
const respondBody = z.object({ waitId: z.string().min(1), value: z.unknown() });
const exportBody = z.object({ path: z.string().trim().min(1).max(1000), overwrite: z.boolean().default(false) });
const aiBody = z.object({ apiKey: z.string().max(500) });
const modelBody = z.object({ model: z.string().min(1).max(100) });

/** 사용자가 적은 폴더나 .env 파일. 다른 파일을 덮어쓰지 않게 이름을 제한한다. */
function envPath(raw: string): string {
  const given = raw.replace(/^"(.*)"$/, '$1');
  if (!path.isAbsolute(given)) throw new UserError('폴더의 전체 경로를 적어 주세요. 예: C:\\Users\\me\\my-app');
  const isFolder = fs.existsSync(given) && fs.statSync(given).isDirectory();
  const file = isFolder ? path.join(given, '.env') : path.normalize(given);
  if (!/^\.env(\.[\w-]+)*$/.test(path.basename(file))) throw new UserError('있는 폴더나 .env 파일의 경로를 적어 주세요.');
  if (!fs.existsSync(path.dirname(file))) throw new UserError('폴더를 찾을 수 없습니다.');
  return file;
}

export function registerRoutes(app: FastifyInstance, { manager, gateway, settings, github, bringToFront, logout, testOrigins, example }: RouteDeps): void {
  const idOf = (request: { params: unknown }) => params.parse(request.params).id;
  const job = (id: string) => {
    const found = manager.jobs().find((j) => j.id === id);
    if (!found) throw new UserError('작업을 찾을 수 없습니다.', 'not_found', 404);
    return found;
  };
  /** 에이전트를 실행할 준비가 됐는지. 안 됐으면 무엇을 해야 하는지 알린다. */
  const assertReady = async () => {
    if (!settings.consented) throw new UserError('데이터 전송 안내를 먼저 확인해 주세요.', 'no_consent', 409);
    if (!(await settings.status()).registered) throw new UserError('에이전트를 쓰려면 본인의 AI 키가 필요합니다. 설정에서 등록해 주세요.', 'no_ai_key', 409);
  };

  app.get('/api/services', () => manager.services());
  // 저장소 내용은 데이터 전송 안내에 동의하고 AI 키를 등록했을 때만 AI로 보낸다.
  const canUseAi = async () => settings.consented && (await settings.status()).registered;
  app.post('/api/services', async (request) => manager.addFromRepo(repoBody.parse(request.body).repo, await canUseAi()));
  app.post('/api/services/:id/repo', async (request) => manager.readService(idOf(request), repoBody.partial().parse(request.body).repo, await canUseAi()));
  app.get('/api/github/repos', () => github.list());
  app.put('/api/settings/github', async (request) => {
    await github.connect(tokenBody.parse(request.body).token);
    return settingsView();
  });
  app.delete('/api/settings/github', async () => {
    await github.disconnect();
    return settingsView();
  });
  app.patch('/api/services/:id', (request) => manager.updateService(idOf(request), serviceBody.partial().parse(request.body)));
  app.delete('/api/services/:id', async (request) => {
    await manager.deleteService(idOf(request));
    return {};
  });
  app.get('/api/services/:id/connections', (request) =>
    Promise.all(manager.connections(idOf(request)).map(async (c): Promise<ConnectionView> => ({
      ...c, keyHint: c.keyRef ? await manager.key(c.id).then((k) => k.slice(0, 4), () => null) : null,
    }))));

  app.post('/api/services/:id/jobs', async (request) => {
    const id = idOf(request);
    const service = manager.services().find((s) => s.id === id);
    if (!service) throw new UserError('서비스를 찾을 수 없습니다.', 'not_found', 404);
    const body = jobBody.parse(request.body);
    const purpose = body.purpose || service.description || service.name;
    const common = { serviceId: id, request: body.request, purpose, ...(body.envName ? { envName: body.envName } : {}) };
    if (!body.docsUrl) {
      await assertReady();
      return manager.launch(common).job;
    }
    const candidate = candidateFrom({ request: body.request, docsUrl: body.docsUrl, testOrigins });
    const confirmed = body.site !== undefined;
    if (confirmed && !candidate.issueSite.origins.includes(body.site ?? '')) throw new UserError('화면에 보인 발급 사이트와 주소가 다릅니다. 다시 확인해 주세요.');
    await assertReady();
    return manager.launch({ ...common, candidate, confirmSite: !confirmed, testCallAgreed: confirmed }).job;
  });
  app.get('/api/services/:id/recommendations', (request) => manager.recommendations(idOf(request)));
  // 사용자가 눌렀을 때만 부른다. 요금이 나오고, 작업은 만들지 않는다.
  app.post('/api/services/:id/recommendations', async (request) => {
    await assertReady();
    return manager.recommend(idOf(request));
  });
  app.post('/api/services/:id/recommendations/hide', (request) => manager.hideRecommendation(idOf(request), hideBody.parse(request.body).name));
  app.get('/api/jobs', () => manager.jobs());
  app.get('/api/jobs/:id', (request) => {
    const id = idOf(request);
    return { job: job(id), logs: manager.logs(id) };
  });
  app.post('/api/jobs/:id/respond', (request) => {
    const { waitId, value } = respondBody.parse(request.body);
    // 늦게 도착한 승인이 다른 동작에 적용되지 않게, 지금 보이는 대기와 번호가 같을 때만 받는다.
    const result = job(idOf(request)).wait?.id === waitId ? gateway.respond(waitId, value) : 'stale';
    if (result === 'stale') throw new UserError('이미 지나간 요청입니다. 지금 화면의 내용을 확인해 주세요.', 'stale', 409);
    if (result === 'invalid') throw new UserError('이 요청에 맞는 답이 아닙니다.');
    return {};
  });
  app.post('/api/jobs/:id/cancel', (request) => {
    manager.cancel(job(idOf(request)).id);
    return {};
  });
  app.post('/api/jobs/:id/resume', async (request) => {
    await assertReady();
    return manager.relaunch(idOf(request)).job;
  });
  app.post('/api/jobs/:id/window', async (request) => {
    job(idOf(request));
    await bringToFront();
    return {};
  });

  app.post('/api/connections/:id/test', (request) => manager.retest(idOf(request)));
  app.post('/api/connections/:id/reveal', async (request) => ({ value: await manager.key(idOf(request)) }));
  app.post('/api/connections/:id/export', async (request) => {
    const { path: raw, overwrite } = exportBody.parse(request.body);
    const file = envPath(raw);
    return { result: await manager.exportKey(idOf(request), file, overwrite), file };
  });
  app.delete('/api/connections/:id', async (request) => {
    await manager.disconnect(idOf(request));
    return {};
  });

  const settingsView = async () => ({ ai: await settings.status(), consented: settings.consented, github: await github.connected(), ...(example ? { example } : {}) });
  app.get('/api/settings', settingsView);
  app.post('/api/settings/consent', () => {
    settings.agree();
    return settingsView();
  });
  app.put('/api/settings/ai', async (request) => {
    await settings.save(aiBody.parse(request.body));
    return settingsView();
  });
  app.put('/api/settings/ai/model', async (request) => {
    await settings.changeModel(modelBody.parse(request.body).model);
    return settingsView();
  });
  app.delete('/api/settings/ai', async () => {
    await settings.remove();
    return settingsView();
  });
  app.post('/api/settings/logout', async () => {
    if (manager.busy) throw new UserError('진행 중인 작업을 먼저 마치거나 중단해 주세요.', 'busy', 409);
    await logout();
    return {};
  });
}
