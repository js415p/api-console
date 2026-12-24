import { useEffect, useState } from 'react';
import { api, type Recommendation, type Service } from './api.ts';
import { ErrorText, SafeLink, useAction } from './ui.tsx';

/** 서비스 설명으로 받은 추천. 발급 요청을 누르기 전에는 작업을 만들지 않는다. */
export function Recommendations({ service, running, connections, onSettings }: { service: Service; running: boolean; connections: number; onSettings: () => void }) {
  const [items, setItems] = useState<Recommendation[]>([]);
  const [asked, setAsked] = useState(false);
  const action = useAction();
  const search = useAction();
  // 연결이 늘거나 줄면 이미 연결된 것을 뺀 목록을 다시 받는다
  useEffect(() => {
    let current = true;
    void api.recommendations(service.id).then((r) => { if (current) setItems(r); }).catch(() => {});
    return () => { current = false; };
  }, [service.id, connections]);

  return (
    <section aria-labelledby="recommended"><h2 id="recommended">에이전트 추천</h2>
      {items.length > 0 ? <ul className="recommendations">{items.map((r) => (
        <li key={r.name} className="recommendation">
          <p className="action">{r.name}</p><p>{r.reason}</p>
          <p className="hint">{r.provider}, 무료로 안내됨 (고르기 전에 다시 확인합니다) <SafeLink href={r.url} /></p>
          <div className="row">
            <button type="button" className="plain" disabled={action.busy || running} aria-label={`${r.name} 발급 요청`} onClick={() => void action.run(() => api.startJob(service.id, { request: `${r.name} (${r.provider})`.slice(0, 200) }))}>발급 요청</button>
            <button type="button" className="plain" disabled={action.busy} aria-label={`${r.name} 숨기기`} onClick={() => void action.run(async () => setItems(await api.hideRecommendation(service.id, r.name)))}>숨기기</button>
          </div>
        </li>))}</ul>
        : <p className="hint">{asked && !search.busy && !search.error ? '알맞은 무료 API를 찾지 못했습니다. 서비스 설명을 더 자세히 적어 보세요.' : service.description ? '서비스 설명을 보고 쓸 만한 무료 API를 찾아 드립니다.' : '무엇을 만들고 있는지 서비스 설명을 적으면 추천받을 수 있습니다.'}</p>}
      <ErrorText>{action.error || search.error}</ErrorText>
      <div className="row"><button type="button" className="plain" disabled={search.busy || !service.description} onClick={() => void search.run(async () => { setItems(await api.recommend(service.id)); setAsked(true); })}>{search.busy ? '찾는 중입니다' : items.length ? '다시 추천 받기' : '추천 받기'}</button>
        {/AI 키|안내를 먼저/.test(search.error) && <button type="button" className="plain" onClick={onSettings}>설정 열기</button>}</div>
    </section>
  );
}
