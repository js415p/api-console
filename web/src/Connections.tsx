import { useEffect, useState, type FormEvent } from 'react';
import { api, type ConnectionView } from './api.ts';
import { ConnectionStatus, Dialog, ErrorText, SafeLink, useAction } from './ui.tsx';

const VERDICT = { ok: '호출에 성공했습니다.', pending: '키 활성화를 기다리는 중일 수 있습니다. 잠시 뒤 다시 테스트해 보세요.', failed: '호출에 실패했습니다.' };

function ExportDialog({ connection, onClose }: { connection: ConnectionView; onClose: () => void }) {
  const action = useAction();
  const [path, setPath] = useState('');
  const [state, setState] = useState<{ result: string; file: string } | null>(null);
  const send = (overwrite: boolean) => void action.run(async () => setState(await api.exportKey(connection.id, path, overwrite)));
  if (state && state.result !== 'needs_confirmation') {
    return (
      <Dialog title="내보냈습니다" onClose={onClose}>
        <p>{state.file}에 {connection.envName}{state.result === 'unchanged' ? '이 이미 같은 값으로 있습니다.' : '을 적었습니다.'} 이 파일은 .gitignore에 넣어 두었습니다.</p>
        <div className="row end"><button onClick={onClose}>닫기</button></div>
      </Dialog>
    );
  }
  return (
    <Dialog title=".env로 내보내기" onClose={onClose}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); send(false); }}>
        <label>프로젝트 폴더의 전체 경로<input value={path} onChange={(e) => { setPath(e.target.value); setState(null); }} required placeholder="C:\Users\me\my-app" autoFocus />
          <small>{connection.envName}이라는 이름으로 적습니다. 다른 값과 주석은 그대로 둡니다.</small></label>
        {state && <p className="warning" role="alert">{state.file}에 {connection.envName}이 이미 있습니다. 새 키로 바꿀까요?</p>}
        <ErrorText>{action.error}</ErrorText>
        <div className="row end"><button type="button" className="plain" onClick={onClose}>취소</button>
          {state ? <button type="button" disabled={action.busy} onClick={() => send(true)}>기존 값 바꾸기</button> : <button disabled={action.busy}>내보내기</button>}</div>
      </form>
    </Dialog>
  );
}

function Connection({ connection, onChange }: { connection: ConnectionView; onChange: () => void }) {
  const action = useAction();
  const [key, setKey] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [open, setOpen] = useState<'export' | 'remove' | null>(null);
  // 다른 창으로 가면 다시 가린다. 화면을 벗어나면 상태와 함께 사라진다.
  useEffect(() => {
    const hide = () => setKey(null);
    window.addEventListener('blur', hide);
    return () => window.removeEventListener('blur', hide);
  }, []);
  const { keyRef, keyHint } = connection;
  // 문서 주소를 직접 적은 연결은 제공기관 대신 주소를 쓰므로 두 번 적지 않는다
  const issuedByHost = connection.issueSite.origins.some((o) => new URL(o).hostname === connection.provider);
  return (
    <li className="connection" data-connection={connection.id}>
      <div className="head"><strong>{connection.name}</strong><ConnectionStatus connection={connection} /></div>
      <p className="hint">{issuedByHost ? null : `${connection.provider}, `}{connection.issueSite.origins.join(', ')} <SafeLink href={connection.docsUrl}>공식 문서</SafeLink></p>
      {connection.statusReason === 'key_activation_pending' && <p>키 활성화를 기다리는 중일 수 있습니다. 잠시 뒤 다시 테스트해 보세요.</p>}
      {connection.status === 'in_progress' && connection.statusReason === 'blocked' && <p>작업이 일시 중지되었습니다. 위의 작업에서 이어서 진행하세요.</p>}
      {connection.statusReason === 'provider_review' && <p>제공기관의 승인을 기다리는 중입니다. 승인되면 작업을 이어서 진행하세요.</p>}
      {keyRef && (
        <>
          <p className="key"><code>{connection.envName}</code> <code className="value">{key ?? `${keyHint ?? ''}••••`}</code></p>
          <div className="row">
            <button type="button" className="plain" disabled={action.busy || !connection.test} title={connection.test ? undefined : '테스트할 주소를 모르는 연결입니다'}
              onClick={() => void action.run(async () => { setMessage(''); setMessage(VERDICT[(await api.test(connection.id)).verdict]); onChange(); })}>테스트 호출</button>
            <button type="button" className="plain" disabled={action.busy} onClick={() => (key ? setKey(null) : void action.run(async () => setKey((await api.reveal(connection.id)).value)))}>{key ? '키 가리기' : '키 보기'}</button>
            <button type="button" className="plain" onClick={() => setOpen('export')}>.env로 내보내기</button>
            <button type="button" className="plain" onClick={() => setOpen('remove')}>연결 해제</button>
          </div>
        </>
      )}
      {message && <p role="status">{message}</p>}
      <ErrorText>{action.error}</ErrorText>
      {open === 'export' && <ExportDialog connection={connection} onClose={() => setOpen(null)} />}
      {open === 'remove' && (
        <Dialog title="연결을 해제할까요?" onClose={() => setOpen(null)}>
          <p>이 컴퓨터에 저장한 {connection.name}의 키를 지웁니다. 발급 사이트에서 받은 키 자체는 그대로 남습니다.</p>
          <ErrorText>{action.error}</ErrorText>
          <div className="row end"><button className="plain" onClick={() => setOpen(null)}>취소</button>
            <button className="danger" disabled={action.busy} onClick={() => void action.run(async () => { await api.disconnect(connection.id); onChange(); })}>연결 해제</button></div>
        </Dialog>
      )}
    </li>
  );
}

export function Connections({ items, onChange }: { items: ConnectionView[] | null; onChange: () => void }) {
  if (!items) return <p>불러오는 중입니다.</p>;
  if (!items.length) return <p className="empty">아직 연결된 API가 없습니다. 추천을 고르거나 직접 요청해 보세요.</p>;
  return <ul className="connections">{items.map((c) => <Connection key={c.id} connection={c} onChange={onChange} />)}</ul>;
}
