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

export type PanelKey = z.infer<typeof s.panelKeySchema>;
export type PanelInput = z.infer<typeof s.panelInputSchema>;

/** 서버 → 화면. 저장하거나 기록하지 않는다. */
export type PanelMessage =
  | { type: 'login.frame'; waitId: string; frameId: number; origin: string; warning?: string; width: number; height: number; image: string }
  | { type: 'login.window'; waitId: string; origin: string; warning?: string }   // 패널로 할 수 없어 Chrome 창에서 해야 함
  | { type: 'login.notice'; text: string }
  | { type: 'login.closed' };

/** 에이전트가 사용자에게 묻는 유일한 통로. CLI, 콘솔, 테스트가 각각 구현한다. */
export interface UserGateway {
  choose(candidates: Candidate[]): Promise<Candidate | null>;
  approve(wait: Extract<UserWait, { kind: 'approval' }>): Promise<boolean>;
  ask(question: string): Promise<string | null>;
  /** 완료를 자동으로 감지하면 signal이 중단된다. 그때 화면이나 입력 대기를 정리한다. */
  handoff(wait: Extract<UserWait, { kind: 'login' | 'takeover' }>, signal?: AbortSignal): Promise<'done' | 'cancelled'>;
  /** 사용자가 직접 조작하는 동안 사이트가 띄운 알림. 모델에는 보내지 않는다. */
  notify?(text: string): void;
}
