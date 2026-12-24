import { useState, type FormEvent } from 'react';
import { api, type Settings } from './api.ts';
import { GithubToken } from './RepoForm.tsx';
import { ErrorText, SafeLink, useAction } from './ui.tsx';

export function DataNotice({ model }: { model: string }) {
  return (
    <ul>
      <li>에이전트가 보는 화면의 글자가 AI 모델{model && `(${model})`}로 전송됩니다. 키, 이메일, 휴대전화 번호는 가리지만 <strong>이름, 아이디, 소속은 전송될 수 있습니다.</strong></li>
      <li>로그인 화면과 비밀번호는 AI에 보내지 않고 저장하지도 않습니다.</li>
      <li>AI 사용 요금은 등록한 키의 계정에 나옵니다. API를 찾거나 추천받을 때 쓰는 웹 검색에는 검색 요금이 따로 붙습니다. Gemini는 웹 검색 대신 내장된 공공 API 목록에서 찾습니다.</li>
      <li>API를 찾거나 추천받을 때 서비스 이름과 설명, 연결된 API 이름을 보냅니다.</li>
      <li>GitHub 저장소를 연결하면 README 같은 md 파일, 설정 파일, 폴더 구조를 AI에 보내 서비스 내용을 정리합니다. 비공개 저장소도 같습니다. 소스 코드 내용은 보내지 않습니다.</li>
      <li>받은 키는 이 컴퓨터의 보안 저장소에만 둡니다.</li>
    </ul>
  );
}

export function SettingsPage({ settings, onChange }: { settings: Settings; onChange: (settings: Settings) => void }) {
  const save = useAction();
  const pick = useAction();     // 모델 바꾸기
  const other = useAction();
  const [message, setMessage] = useState('');
  const { ai } = settings;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    // 키는 상태에 두지 않고 보낸 뒤 입력란을 비운다.
    const input = form.querySelector<HTMLInputElement>('[name=apiKey]');
    const apiKey = input?.value ?? '';
    if (input) input.value = '';
    void save.run(async () => {
      setMessage('');
      onChange(await api.saveAi(apiKey));
      setMessage('키를 확인하고 등록했습니다.');
    });
  };
  return (
    <>
      <h1>설정</h1>
      <section aria-labelledby="ai"><h2 id="ai">내 AI 키</h2>
        {settings.example ? <p>지금은 체험 모드라 AI 키를 쓰지 않습니다. 실제로 쓰려면 이 창을 닫고 <strong>start.cmd</strong>로 연 콘솔에서 키를 등록해 주세요.</p> : <>
        <p>{ai.registered ? <><span className="status ok">등록됨</span> {ai.label}, {ai.model}{ai.source === 'env' && ' (.env의 개발용 키)'}</> : <span className="status idle">등록 안 됨</span>}</p>
        {ai.source === 'user' && <div className="pick">
          <label htmlFor="model">모델</label>
          <select id="model" value={ai.model} disabled={pick.busy} onChange={(e) => {
            const { value } = e.target;
            void pick.run(async () => { setMessage(''); onChange(await api.saveModel(value)); setMessage('모델을 바꿨습니다. 다음 작업부터 씁니다.'); });
          }}>
            {!ai.models.some((m) => m.id === ai.model) && <option value={ai.model}>{ai.model} (지금 쓰는 모델)</option>}
            {ai.models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
          <small>금액은 100만 토큰당입니다. 금액과 무료 한도는 달라졌을 수 있습니다.</small>
          <ErrorText>{pick.error}</ErrorText>
        </div>}
        {ai.notice && <p className="banner" role="note">{ai.notice}</p>}
        <form onSubmit={submit}>
          <label>API 키<input name="apiKey" type="password" required autoComplete="off" data-1p-ignore data-lpignore="true" />
            <small>Gemini, Claude, OpenAI 키를 쓸 수 있고, 어느 쪽인지는 자동으로 구분합니다. 무료로 쓰려면 Gemini 키를 넣으세요. 대신 Gemini 무료 등급에 보낸 내용은 Google이 제품 개선에 쓰고 사람이 읽을 수도 있습니다. 모델은 등록한 뒤 목록에서 고릅니다. 등록한 뒤에는 다시 보여주지 않습니다.</small></label>
          <p className="hint">키 만드는 곳: {ai.providers.map((p) => <span key={p.label}>{p.label} <SafeLink href={p.keyPage} /> </span>)}</p>
          <ErrorText>{save.error}</ErrorText>
          {message && <p role="status">{message}</p>}
          <div className="row"><button disabled={save.busy}>{save.busy ? '확인하는 중' : ai.source === 'user' ? '키 바꾸기' : '확인하고 등록'}</button>
            {ai.source === 'user' && <button type="button" className="plain" disabled={other.busy} onClick={() => void other.run(async () => { onChange(await api.removeAi()); setMessage('등록한 키를 이 컴퓨터에서 지웠습니다.'); })}>등록한 키 지우기</button>}</div>
        </form>
        </>}
      </section>
      <section aria-labelledby="github"><h2 id="github">GitHub</h2>
        {settings.github ? <><p><span className="status ok">연결됨</span> 서비스를 추가할 때 저장소를 목록에서 고를 수 있습니다.</p>
          <div className="row"><button type="button" className="plain" disabled={other.busy} onClick={() => void other.run(async () => onChange(await api.disconnectGithub()))}>연결 끊기</button></div></>
          : <><p>공개 저장소는 연결하지 않아도 주소만으로 읽을 수 있습니다. 비공개 저장소를 쓰려면 연결하세요.</p><GithubToken onSettings={onChange} /></>}
      </section>
      <section aria-labelledby="data"><h2 id="data">데이터 전송</h2><DataNotice model={ai.model} /></section>
      <section aria-labelledby="login"><h2 id="login">발급 사이트 로그인</h2>
        <p>작업용 Chrome에는 발급 사이트의 로그인 상태가 남아 있습니다.</p>
        <button type="button" className="plain" disabled={other.busy} onClick={() => void other.run(async () => { await api.logout(); setMessage('로그인 상태를 지웠습니다.'); })}>로그인 상태 지우기</button>
        <ErrorText>{other.error}</ErrorText>
      </section>
    </>
  );
}
