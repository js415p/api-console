import { useCallback, useEffect, useState } from 'react';
import { api, messageOf, type Job, type Service, type Settings } from './api.ts';
import { JobView } from './JobView.tsx';
import { RepoForm } from './RepoForm.tsx';
import { ServicePage } from './ServicePage.tsx';
import { DataNotice, SettingsPage } from './Settings.tsx';
import { socket } from './socket.ts';
import { Dialog, ErrorText, JobStatus, useAction } from './ui.tsx';

type Page = { at: 'service'; id: string } | { at: 'jobs' } | { at: 'settings' };

/** 새로고침해도 같은 화면이 나오게 주소 뒤에 적어 둔다. */
function readPage(): Page | null {
  const [at, id] = location.hash.slice(2).split('/');
  if (at === 'jobs' || at === 'settings') return { at };
  return at === 'service' && id ? { at, id } : null;
}

function FirstRun({ settings, onAgree }: { settings: Settings; onAgree: (s: Settings) => void }) {
  const action = useAction();
  return (
    <Dialog title="시작하기 전에">
      <DataNotice model={settings.ai.model} />
      <ErrorText>{action.error}</ErrorText>
      <div className="row end"><button disabled={action.busy} onClick={() => void action.run(async () => onAgree(await api.consent()))}>확인했고 동의합니다</button></div>
    </Dialog>
  );
}

function JobsPage({ jobs, services }: { jobs: Job[]; services: Service[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const nameOf = (job: Job) => services.find((s) => s.id === job.serviceId)?.name ?? (job.serviceId === 'cli' ? '터미널에서 실행' : '삭제된 서비스');
  return (
    <>
      <h1>작업</h1>
      {!jobs.length && <p className="empty">아직 작업이 없습니다. 서비스에서 API를 요청하면 여기에 기록됩니다.</p>}
      <ul className="jobs">{jobs.toReversed().map((job) => (
        <li key={job.id}>
          <button type="button" className="plain wide" aria-expanded={open === job.id} onClick={() => setOpen(open === job.id ? null : job.id)}><span>{job.request}</span><span className="hint">{nameOf(job)}</span><JobStatus job={job} /></button>
          {open === job.id && <JobView job={job} />}
        </li>
      ))}</ul>
    </>
  );
}

export function App() {
  const [services, setServices] = useState<Service[] | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [page, setPage] = useState<Page | null>(readPage);
  const [online, setOnline] = useState(true);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const [wide] = useState(() => window.matchMedia('(min-width: 901px)').matches); // 좁은 화면에서는 서비스 목록을 접어 둔다

  const go = (next: Page) => {
    location.hash = next.at === 'service' ? `/service/${next.id}` : `/${next.at}`;
  };
  const loadServices = useCallback(async () => setServices(await api.services()), []);
  const loadAll = useCallback(async () => {
    try {
      const [, list, config] = await Promise.all([loadServices(), api.jobs(), api.settings()]);
      setJobs(list);
      setSettings(config);
      setError('');
    } catch (e) {
      setError(messageOf(e));
    }
  }, [loadServices]);

  useEffect(() => {
    const onHash = () => setPage(readPage());
    window.addEventListener('hashchange', onHash);
    const stopMessages = socket.listen((m) => {
      if (m.type === 'job.updated') setJobs((old) => (old.some((j) => j.id === m.job.id) ? old.map((j) => (j.id === m.job.id ? m.job : j)) : [...old, m.job]));
    });
    // 연결될 때마다 처음부터 다시 읽는다. 끊긴 동안의 변화를 놓치지 않기 위해서다.
    const stopState = socket.onState((state) => {
      setOnline(state);
      if (state) void loadAll();
    });
    socket.open();
    return () => {
      window.removeEventListener('hashchange', onHash);
      stopMessages();
      stopState();
    };
  }, [loadAll]);

  const service = services?.find((s) => page?.at === 'service' && s.id === page.id) ?? (page?.at === 'jobs' || page?.at === 'settings' ? undefined : services?.[0]);
  const waiting = jobs.find((j) => j.status === 'waiting_user');
  // 작업용 Chrome이나 다른 탭을 보고 있어도 할 일이 생긴 것을 알 수 있게 한다.
  const myTurn = waiting !== undefined;
  useEffect(() => { document.title = myTurn ? '● 내 차례 - API 콘솔' : 'API 콘솔'; }, [myTurn]);
  const waitsElsewhere = waiting && waiting.serviceId !== service?.id && page?.at !== 'jobs';

  return (
    <div className="shell">
      <nav aria-label="메뉴">
        <p className="brand">API 콘솔</p>
        <details open={wide}><summary>내 서비스</summary>
          <ul>{services?.map((s) => <li key={s.id}><button type="button" className="nav" aria-current={s.id === service?.id ? 'page' : undefined} onClick={() => go({ at: 'service', id: s.id })}>{s.name}</button></li>)}</ul>
          <button type="button" className="nav add" onClick={() => setAdding(true)}>서비스 추가</button>
        </details>
        <button type="button" className="nav" aria-current={page?.at === 'jobs' ? 'page' : undefined} onClick={() => go({ at: 'jobs' })}>작업</button>
        <button type="button" className="nav" aria-current={page?.at === 'settings' ? 'page' : undefined} onClick={() => go({ at: 'settings' })}>설정</button>
      </nav>
      <main>
        {!online && <p className="banner" role="alert">콘솔 서버와 연결이 끊겼습니다. 터미널에서 실행 중인지 확인해 주세요.</p>}
        <ErrorText>{error}</ErrorText>
        {waitsElsewhere && <p className="banner wait" role="status">"{waiting.request}" 작업이 기다리고 있습니다. <button type="button" className="plain" onClick={() => go(services?.some((s) => s.id === waiting.serviceId) ? { at: 'service', id: waiting.serviceId } : { at: 'jobs' })}>보러 가기</button></p>}
        {settings && !settings.ai.registered && page?.at !== 'settings' && <p className="banner">에이전트를 쓰려면 본인의 AI 키가 필요합니다. <button type="button" className="plain" onClick={() => go({ at: 'settings' })}>설정에서 등록</button></p>}

        {page?.at === 'jobs' && <JobsPage jobs={jobs} services={services ?? []} />}
        {page?.at === 'settings' && settings && <SettingsPage settings={settings} onChange={setSettings} />}
        {service && settings && <ServicePage key={service.id} service={service} jobs={jobs} onServices={loadServices} settings={settings} onChange={setSettings} onSettings={() => go({ at: 'settings' })} example={settings?.example} />}
        {services && !services.length && !service && page?.at !== 'jobs' && page?.at !== 'settings' && (
          <div className="empty"><h1>만들고 있는 서비스를 추가하세요</h1><p>GitHub 저장소를 연결하면 무엇을 만드는지 읽고 필요한 API를 추천해 드립니다.</p><button type="button" onClick={() => setAdding(true)}>서비스 추가</button></div>
        )}
      </main>
      {adding && <Dialog title="서비스 추가" onClose={() => setAdding(false)}>
        <RepoForm settings={settings} onSettings={setSettings} submit="추가" onCancel={() => setAdding(false)} onSubmit={async (repo) => { const made = await api.addService(repo); await loadServices(); setAdding(false); go({ at: 'service', id: made.id }); }} /></Dialog>}
      {settings && !settings.consented && <FirstRun settings={settings} onAgree={setSettings} />}
    </div>
  );
}
