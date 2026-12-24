import { useEffect, useState, type FormEvent } from 'react';
import { api, type RepoChoice, type Settings } from './api.ts';
import { ErrorText, SafeLink, useAction } from './ui.tsx';

// 권한과 이름이 미리 채워진 토큰 만들기 화면
const NEW_TOKEN = 'https://github.com/settings/personal-access-tokens/new?name=API-Console&description=Read-only&expires_in=90&contents=read';

/** 비공개 저장소를 읽기 위한 연결. 토큰은 상태에 두지 않고 보낸 뒤 입력란을 비운다. */
export function GithubToken({ onSettings }: { onSettings: (s: Settings) => void }) {
  const action = useAction();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const input = event.currentTarget.querySelector<HTMLInputElement>('[name=token]');
    const token = input?.value ?? '';
    if (input) input.value = '';
    void action.run(async () => onSettings(await api.connectGithub(token)));
  };
  return (
    <form onSubmit={submit}>
      <ol className="steps">
        <li>아래 주소를 엽니다. 읽기 권한이 미리 골라져 있습니다.<br /><SafeLink href={NEW_TOKEN} /></li>
        <li>Repository access에서 연결할 저장소를 고르고 Generate token을 누릅니다.</li>
        <li>나온 값을 여기에 붙여 넣습니다.</li>
      </ol>
      <label>GitHub 토큰<input name="token" type="password" required autoComplete="off" data-1p-ignore data-lpignore="true" /><small>이 컴퓨터의 보안 저장소에만 두고, AI에는 보내지 않습니다.</small></label>
      <ErrorText>{action.error}</ErrorText>
      <div className="row"><button className="plain" disabled={action.busy}>{action.busy ? '확인하는 중' : 'GitHub 연결'}</button></div>
    </form>
  );
}

/** 저장소를 고르면 이름과 설명은 에이전트가 읽어서 정한다. */
export function RepoForm({ settings, onSettings, submit, onSubmit, onCancel }: {
  settings: Settings | null; onSettings: (s: Settings) => void; submit: string; onSubmit: (repo: string) => Promise<unknown>; onCancel: () => void;
}) {
  const [repos, setRepos] = useState<RepoChoice[]>([]);
  const action = useAction();
  const load = useAction();
  const connected = settings?.github === true;
  useEffect(() => {
    if (connected) void load.run(async () => setRepos(await api.repos()));
  }, [connected]);
  const send = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const field = (name: string) => ((data.get(name) as string | null) ?? '').trim();
    void action.run(() => onSubmit(field('url') || field('repo')));
  };
  return (
    <>
      <form onSubmit={send}>
        {repos.length > 0 && <label>내 저장소<select name="repo">{repos.map((r) => <option key={r.fullName} value={r.fullName}>{r.fullName}{r.private ? ' (비공개)' : ''}</option>)}</select></label>}
        <label>{repos.length ? '또는 저장소 주소' : 'GitHub 저장소 주소'}<input name="url" required={!repos.length} maxLength={300} placeholder="https://github.com/내아이디/내프로젝트" autoFocus />
          <small>README 같은 md 파일과 프로젝트 구성을 읽고 이름과 설명을 정합니다. 소스 코드 내용은 읽지 않습니다.</small></label>
        {settings?.ai.notice && <p className="banner" role="note">{settings.ai.notice} 저장소에서 읽은 내용도 같습니다.</p>}
        {settings && !settings.ai.registered && <p className="hint">AI 키를 등록하기 전에는 README의 첫 문단을 그대로 씁니다.</p>}
        <ErrorText>{action.error || load.error}</ErrorText>
        <div className="row end"><button type="button" className="plain" onClick={onCancel}>취소</button><button disabled={action.busy}>{action.busy ? '저장소를 읽는 중입니다' : submit}</button></div>
      </form>
      {!connected && <details><summary>비공개 저장소인가요?</summary><GithubToken onSettings={onSettings} /></details>}
    </>
  );
}
