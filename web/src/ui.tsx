import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { messageOf, type ConnectionView, type Job } from './api.ts';

/** 웹이나 에이전트에서 온 주소는 http(s)일 때만 링크로 만든다. */
export function SafeLink({ href, children }: { href: string; children?: ReactNode }) {
  const safe = URL.canParse(href) && /^https?:$/.test(new URL(href).protocol);
  return safe ? <a href={href} target="_blank" rel="noopener noreferrer">{children ?? href}</a> : <span>{children ?? href}</span>;
}

const STATUS: Record<ConnectionView['status'], [label: string, tone: string]> = {
  not_issued: ['미발급', 'idle'], in_progress: ['진행 중', 'run'], needs_login: ['로그인 필요', 'wait'],
  needs_approval: ['승인 필요', 'wait'], ok: ['정상', 'ok'], error: ['오류', 'bad'],
};
export function ConnectionStatus({ connection }: { connection: ConnectionView }) {
  const [label, tone] = connection.statusReason === 'key_activation_pending' ? ['활성화 대기', 'wait'] : STATUS[connection.status];
  return <span className={`status ${tone}`}>{label}</span>;
}

const JOB: Record<Job['status'], [label: string, tone: string]> = {
  running: ['진행 중', 'run'], waiting_user: ['내 차례', 'wait'], paused: ['일시 중지', 'idle'], succeeded: ['완료', 'ok'], failed: ['실패', 'bad'], cancelled: ['중단함', 'idle'],
};
export function JobStatus({ job }: { job: Job }) {
  const [label, tone] = JOB[job.status];
  return <span className={`status ${tone}`}>{label}</span>;
}

/** 누르는 동안 다시 누를 수 없고, 실패하면 이유를 알린다. */
export function useAction(): { busy: boolean; error: string; run: (action: () => Promise<unknown>) => Promise<void>; clear: () => void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return {
    busy, error, clear: () => setError(''),
    run: async (action) => {
      setBusy(true);
      setError('');
      try {
        await action();
      } catch (e) {
        setError(messageOf(e));
      } finally {
        setBusy(false);
      }
    },
  };
}

export const ErrorText = ({ children }: { children: string }) => (children ? <p className="error" role="alert">{children}</p> : null);

export function Dialog({ title, onClose, children }: { title: string; onClose?: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose?.(); }}>
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}

export function ServiceForm({ initial, submit, onSubmit, onCancel }: {
  initial?: { name: string; description: string }; submit: string;
  onSubmit: (value: { name: string; description: string }) => Promise<unknown>; onCancel: () => void;
}) {
  const action = useAction();
  const send = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const field = (name: string) => (data.get(name) as string | null) ?? '';
    void action.run(() => onSubmit({ name: field('name'), description: field('description') }));
  };
  return (
    <form onSubmit={send}>
      <label>이름<input name="name" required maxLength={60} defaultValue={initial?.name} autoFocus /></label>
      <label>무엇을 만들고 있나요?<textarea name="description" maxLength={1000} rows={3} defaultValue={initial?.description} />
        <small>저장소를 보고 정리한 내용입니다. 신청서의 활용 목적에 쓰이니 다르면 고쳐 주세요.</small></label>
      <ErrorText>{action.error}</ErrorText>
      <div className="row end"><button type="button" className="plain" onClick={onCancel}>취소</button><button disabled={action.busy}>{submit}</button></div>
    </form>
  );
}
