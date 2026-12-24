import type { FormEvent } from 'react';
import type { UserWait } from '../../src/shared/types.ts';
import { api, type Job } from './api.ts';
import { LoginPanel } from './LoginPanel.tsx';
import { ErrorText, SafeLink, useAction } from './ui.tsx';

const TITLE: Record<UserWait['kind'], string> = {
  choice: '어떤 API로 진행할까요?', login: '직접 로그인해 주세요', approval: '승인이 필요합니다', question: '에이전트가 묻습니다', takeover: '직접 처리해 주세요',
};
const COST = { free: '무료', free_tier_no_card: '무료 한도 있음 (카드 불필요)', paid: '유료', unknown: '확인 안 됨' } as const;

/** 버튼에는 "승인" 대신 실제로 일어날 일을 적는다. */
function approveLabel(action: string, consents: boolean): string {
  if (action.startsWith('사이트 확인창')) return '확인창 수락';
  if (consents) return `동의하고 ${action}`;
  if (action.startsWith('저장한 키를 보내')) return '키를 보내 테스트';
  return action;
}

/** 지금 사용자가 해야 할 일 하나. */
export function UserPanel({ job, wait }: { job: Job; wait: UserWait }) {
  const action = useAction();
  const respond = (value: unknown) => void action.run(() => api.respond(job.id, wait.id, value));
  const cancel = () => void action.run(() => api.cancel(job.id));
  const stop = <button type="button" className="plain" onClick={cancel}>작업 중단</button>;

  const body = () => {
    switch (wait.kind) {
      case 'choice':
        return (
          <>
            {wait.goal && <p>찾은 기준: {wait.goal}</p>}
            {wait.candidates.map((c, index) => (
          <div key={c.docsUrl} className="candidate">
            <p className="action">{c.name}</p><p>{c.reason}</p>
            <dl>
              <dt>제공기관</dt><dd>{c.provider}</dd>
              <dt>발급 사이트</dt><dd><strong className="origin">{c.issueSite.origins.join(', ')}</strong></dd>
              <dt>공식 문서</dt><dd><SafeLink href={c.docsUrl} /></dd>
              <dt>비용</dt><dd>{COST[c.cost]}</dd>
              <dt>호출 한도</dt><dd>{c.quota ?? '확인 안 됨'}</dd>
              <dt>승인 방식</dt><dd>{c.approval === 'auto' ? '자동' : c.approval === 'manual' ? '담당자 심사' : '확인 안 됨'}</dd>
            </dl>
            <div className="row"><button type="button" className={index ? 'plain' : ''} aria-label={`${c.name}, 이 API로 진행`} disabled={action.busy} onClick={() => respond(index)}>이 API로 진행</button></div>
          </div>
            ))}
            <p className="hint">고른 API의 발급 사이트에서만 입력하고 신청합니다. 본인 계정에 신청 기록이 남습니다. 받은 키는 같은 기관의 API로 한 번 보내 확인합니다. 사이트 약관이 자동화를 허용하는지 먼저 확인하세요.</p>
            <div className="row">{wait.canRetry && <button type="button" className="plain" disabled={action.busy} onClick={() => respond(null)}>다시 찾기</button>}
              {wait.goal ? stop : <button type="button" className="plain" disabled={action.busy} onClick={() => respond(null)}>그만두기</button>}</div>
          </>
        );
      case 'login':
        return <LoginPanel wait={wait} onCancel={cancel} />;
      case 'approval':
        return (
          <>
            <p className="action">{wait.action}</p>
            <p>사이트 <strong className="origin">{wait.origin}</strong></p>
            {wait.consents && <div className="consents"><p>함께 동의하는 항목</p><ul>{wait.consents.map((c, i) => <li key={i}>{c}</li>)}</ul>
              <button type="button" className="plain" onClick={() => void action.run(() => api.openWindow(job.id))}>Chrome 창에서 약관 보기</button></div>}
            {wait.fields.length > 0 && <dl className="fields">{wait.fields.map((f, i) => [<dt key={`t${i}`}>{f.label}</dt>, <dd key={`d${i}`}>{f.value}</dd>])}</dl>}
            {wait.agentNote && <p className="note">에이전트의 설명: {wait.agentNote}</p>}
            <div className="row"><button type="button" disabled={action.busy} onClick={() => respond(true)}>{approveLabel(wait.action, Boolean(wait.consents))}</button>
              <button type="button" className="plain" disabled={action.busy} onClick={() => respond(false)}>거절</button></div>
          </>
        );
      case 'question':
        return (
          <form onSubmit={(e: FormEvent<HTMLFormElement>) => {
            e.preventDefault();
            respond(new FormData(e.currentTarget).get('answer'));
          }}>
            <label><span className="action">{wait.question}</span><textarea name="answer" required rows={3} maxLength={2000} autoFocus /></label>
            <p className="hint">답변은 AI에 전달될 수 있습니다. 비밀번호나 키를 적지 마세요.</p>
            <div className="row"><button disabled={action.busy}>보내기</button>{stop}</div>
          </form>
        );
      case 'takeover':
        return (
          <>
            <p className="action">{wait.reason}</p>
            <div className="row"><button type="button" className="plain" onClick={() => void action.run(() => api.openWindow(job.id))}>Chrome 창 열기</button>
              <button type="button" disabled={action.busy} onClick={() => respond('done')}>다 했어요</button>{stop}</div>
          </>
        );
    }
  };
  return (
    <section className="docket" aria-label="내가 할 일" data-kind={wait.kind}>
      <h3>{wait.kind === 'choice' && !wait.goal ? '이 사이트에서 발급받을까요?' : TITLE[wait.kind]}</h3>
      {body()}
      <ErrorText>{action.error}</ErrorText>
    </section>
  );
}
