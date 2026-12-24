import type { z } from 'zod';
import type * as s from './schemas.ts';

export type ServiceId = string;
export type JobId = string;
export type ConnectionId = string;

export type Phase = z.infer<typeof s.phaseSchema>;
export type JobStatus = z.infer<typeof s.jobStatusSchema>;
export type ApiStatus = z.infer<typeof s.apiStatusSchema>;
export type ResultCode = z.infer<typeof s.resultCodeSchema>;

export type Service = z.infer<typeof s.serviceSchema>;
export type IssueSite = z.infer<typeof s.issueSiteSchema>;
export type ApiConnection = z.infer<typeof s.apiConnectionSchema>;
export type Candidate = z.infer<typeof s.candidateSchema>;
export type TestRequest = z.infer<typeof s.testRequestSchema>;
export type UserWait = z.infer<typeof s.userWaitSchema>;
export type Job = z.infer<typeof s.jobSchema>;

/** 에이전트가 사용자에게 묻는 유일한 통로. CLI, 콘솔, 테스트가 각각 구현한다. */
export interface UserGateway {
  choose(candidates: Candidate[]): Promise<Candidate | null>;
  approve(wait: Extract<UserWait, { kind: 'approval' }>): Promise<boolean>;
  ask(question: string): Promise<string | null>;
  /** 완료를 자동으로 감지하면 signal이 중단된다. 그때 화면이나 입력 대기를 정리한다. */
  handoff(wait: Extract<UserWait, { kind: 'login' | 'takeover' }>, signal?: AbortSignal): Promise<'done' | 'cancelled'>;
}
