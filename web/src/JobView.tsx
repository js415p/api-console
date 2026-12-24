import { useEffect, useRef, useState } from 'react';
import { api, type Job, type JobLogLine } from './api.ts';
import { socket } from './socket.ts';
import { ErrorText, JobStatus, useAction } from './ui.tsx';
import { UserPanel } from './UserPanel.tsx';

const PHASES: [Job['phase'], string][] = [['goal', '요청 정리'], ['discover', 'API 찾기'], ['compare', '고르기'], ['apply', '신청'], ['retrieve', '키 찾기'], ['verify', '테스트']];
const EVENTS: Record<string, string> = {
  set_goal: '요청 정리', search_web: '검색', propose_candidates: '후보 정리', open_url: '주소 열기', click: '누르기', fill: '입력', select: '고르기', set_checked: '체크', ask_user: '질문', request_takeover: '사용자에게 넘김', screenshot: '화면 찍기',
  go_retrieve: '키 찾기 시작', go_apply: '신청으로 돌아감', save_key: '키 저장', test_key: '테스트 호출', finish: '마무리',
};
const VERDICTS: Record<string, string> = { allow: '', approve: '승인 요청', deny: '막음', handoff: '사용자 차례' };

// 사용자에게 의미 없는 줄은 뺀다. 끝난 이유는 위에 따로 보여준다.
const HIDDEN = new Set(['모델 응답', '끝', 'finish']);
const RESULT: Record<string, string> = { ok: '성공', pending: '활성화 대기', failed: '실패' };
const resultText = (text?: string) => text?.replace(/\b(ok|pending|failed)$/, (code) => RESULT[code] ?? code);
const lineText = (l: JobLogLine) => [EVENTS[l.event] ?? l.event, l.target, l.verdict && VERDICTS[l.verdict], resultText(l.result)].filter(Boolean).join(', ');
const timeText = (iso: string) => new Date(iso).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** 작업 하나: 단계, 내가 할 일, 기록 */
export function JobView({ job }: { job: Job }) {
  const [logs, setLogs] = useState<JobLogLine[]>([]);
  const action = useAction();
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    let current = true;
    setLogs([]);
    void api.job(job.id).then((r) => { if (current) setLogs(r.logs); }).catch(() => {});
    const stop = socket.listen((m) => { if (m.type === 'job.log' && m.jobId === job.id) setLogs((old) => [...old, m.line]); });
    return () => {
      current = false;
      stop();
    };
  }, [job.id]);
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }); }, [logs]);

  const active = job.status === 'running' || job.status === 'waiting_user';
  const shown = logs.filter((l) => !HIDDEN.has(l.event));
  const at = PHASES.findIndex(([phase]) => phase === job.phase);
  const { inputTokens, outputTokens, searches } = job.usage;
  return (
    <section className="job" aria-label="작업">
      <div className="head"><h2>{job.request}</h2><JobStatus job={job} />
        {active && <button type="button" className="plain" onClick={() => void action.run(() => api.cancel(job.id))}>중단</button>}
        {job.status === 'paused' && <button type="button" disabled={action.busy} onClick={() => void action.run(() => api.resume(job.id))}>이어서 진행</button>}
      </div>
      <ol className="phases">{PHASES.map(([phase, label], i) => (
        <li key={phase} aria-current={active && i === at ? 'step' : undefined} className={i < at || job.status === 'succeeded' ? 'done' : ''}>{label}</li>
      ))}</ol>
      <ErrorText>{action.error}</ErrorText>
      {active && job.phase !== 'compare' && <p className="row hint">에이전트가 숨겨 둔 Chrome 창에서 작업하고 있습니다. 할 일이 생기면 이 화면에 나타납니다. <button type="button" className="plain" onClick={() => void action.run(() => api.openWindow(job.id))}>작업 화면 보기</button></p>}
      {job.result && <p className="result" role="status">{job.result.message}</p>}
      <div className={job.wait ? 'split' : ''}>
        {job.wait && <UserPanel key={job.wait.id} job={job} wait={job.wait} />}
        <div className="log">
          <h3>작업 기록</h3>
          {shown.length ? <ol ref={list} tabIndex={0} aria-label="작업 기록">{shown.map((l, i) => <li key={i} className={l.verdict === 'deny' ? 'deny' : ''}><time>{timeText(l.at)}</time> {lineText(l)}</li>)}</ol>
            : <p className="hint">{active ? '곧 시작합니다.' : '기록은 콘솔을 끄면 지워집니다.'}</p>}
          <p className="hint">{job.steps}단계, 토큰 {(inputTokens + outputTokens).toLocaleString('ko-KR')}개{searches ? `, 웹 검색 ${searches}번` : ''} 사용</p>
        </div>
      </div>
    </section>
  );
}
