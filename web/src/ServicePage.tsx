import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, type ConnectionView, type Job, type Service, type Settings } from './api.ts';
import { Connections } from './Connections.tsx';
import { JobView } from './JobView.tsx';
import { RepoForm } from './RepoForm.tsx';
import { Recommendations } from './Recommendations.tsx';
import { socket } from './socket.ts';
import { Dialog, ErrorText, SafeLink, ServiceForm, useAction } from './ui.tsx';

export function ServicePage({ service, jobs, onServices, settings, onChange, onSettings, example }: { settings: Settings; onChange: (s: Settings) => void; example?: { request: string } | undefined; service: Service; jobs: Job[]; onServices: () => Promise<void>; onSettings: () => void }) {
  const [connections, setConnections] = useState<ConnectionView[] | null>(null);
  const [open, setOpen] = useState<'edit' | 'repo' | 'delete' | null>(null);
  const [docsUrl, setDocsUrl] = useState('');
  const site = URL.canParse(docsUrl) && /^https?:$/.test(new URL(docsUrl).protocol) ? new URL(docsUrl).origin : '';
  const action = useAction();
  const remove = useAction();
  const read = useAction();
  const load = useCallback(() => void api.connections(service.id).then(setConnections).catch(() => {}), [service.id]);
  useEffect(() => {
    load();
    return socket.listen((m) => { if (m.type === 'connections.updated' && m.serviceId === service.id) load(); });
  }, [load, service.id]);

  const job = jobs.findLast((j) => j.serviceId === service.id);
  const running = jobs.some((j) => j.status === 'running' || j.status === 'waiting_user');
  const keys = connections?.filter((c) => c.keyRef) ?? [];
  const request = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const field = (name: string) => (data.get(name) as string | null) ?? '';
    void action.run(async () => {
      await api.startJob(service.id, { request: field('request'), ...(site ? { docsUrl, site } : {}) });
      form.reset();
      setDocsUrl('');
    });
  };
  return (
    <>
      <header className="head">
        <h1>{service.name}</h1><span className="plan">플랜 무료</span>
        <button type="button" className="plain" onClick={() => setOpen('edit')}>수정</button>
        <button type="button" className="plain" onClick={() => setOpen('delete')}>삭제</button>
      </header>
      {service.description && <p className="lead">{service.description}</p>}
      <div className="row repo">{service.repo ? <>
        <SafeLink href={`https://github.com/${service.repo.fullName}`} />
        <button type="button" className="plain" disabled={read.busy} onClick={() => void read.run(async () => { await api.readRepo(service.id); await onServices(); })}>{read.busy ? '읽는 중입니다' : '저장소 다시 읽기'}</button></>
        : <button type="button" className="plain" onClick={() => setOpen('repo')}>GitHub 저장소 연결</button>}</div>
      <ErrorText>{read.error}</ErrorText>

      {job && <JobView key={job.id} job={job} />}

      <section aria-labelledby="connected"><h2 id="connected">연결된 API</h2><Connections items={connections} onChange={load} /></section>

      <Recommendations service={service} running={running} connections={connections?.length ?? 0} onSettings={onSettings} />

      <section aria-labelledby="request"><h2 id="request">API 요청</h2>
        <form className="request" onSubmit={request}>
          <label>필요한 API<input name="request" required maxLength={200} defaultValue={example?.request} placeholder="서울 미세먼지 정보가 필요해" /></label>
          <details><summary>공식 문서 주소를 알고 있어요</summary><label>공식 문서 주소<input name="docsUrl" type="url" value={docsUrl} onChange={(e) => setDocsUrl(e.target.value)} placeholder="https://www.data.go.kr/data/15084084/openapi.do" />
            <small>적으면 찾는 과정을 건너뛰고 바로 신청합니다.</small></label></details>
          {!docsUrl && <p className="hint">에이전트가 무료 API를 찾아 보여드립니다. 고르기 전에는 아무것도 신청하지 않습니다.</p>}
          {site && <div className="agree" id="site"><p>에이전트는 <strong className="origin">{site}</strong> 에서만 입력하고 신청합니다.</p>
            <p className="hint">본인 계정에 신청 기록이 남습니다. 받은 키는 같은 기관의 API로 한 번 보내 확인합니다. 사이트 약관이 자동화를 허용하는지 먼저 확인하세요.</p></div>}
          <ErrorText>{action.error}</ErrorText>
          <div className="row"><button disabled={action.busy || running || (docsUrl !== '' && !site)}>발급 요청</button>
            {running && <span className="hint">지금은 한 번에 한 작업만 할 수 있습니다.</span>}
            {/AI 키|안내를 먼저/.test(action.error) && <button type="button" className="plain" onClick={onSettings}>설정 열기</button>}</div>
        </form>
      </section>

      {open === 'repo' && <Dialog title="GitHub 저장소 연결" onClose={() => setOpen(null)}>
        <RepoForm settings={settings} onSettings={onChange} submit="연결" onCancel={() => setOpen(null)} onSubmit={async (repo) => { await api.readRepo(service.id, repo); await onServices(); setOpen(null); }} /></Dialog>}
      {open === 'edit' && <Dialog title="서비스 수정" onClose={() => setOpen(null)}>
        <ServiceForm initial={service} submit="저장" onCancel={() => setOpen(null)} onSubmit={async (v) => { await api.editService(service.id, v); await onServices(); setOpen(null); }} /></Dialog>}
      {open === 'delete' && <Dialog title={`${service.name}을(를) 삭제할까요?`} onClose={() => setOpen(null)}>
        {keys.length ? <><p>이 컴퓨터에 저장한 아래 키도 함께 지워집니다. 되돌릴 수 없습니다.</p><ul>{keys.map((c) => <li key={c.id}>{c.name} ({c.envName})</li>)}</ul></> : <p>저장한 키는 없습니다. 작업 기록도 함께 지워집니다.</p>}
        <ErrorText>{remove.error}</ErrorText>
        <div className="row end"><button className="plain" onClick={() => setOpen(null)}>취소</button>
          <button className="danger" disabled={remove.busy} onClick={() => void remove.run(async () => { await api.deleteService(service.id); await onServices(); })}>{keys.length ? '키와 함께 삭제' : '삭제'}</button></div></Dialog>}
    </>
  );
}
