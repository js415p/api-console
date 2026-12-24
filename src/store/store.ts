import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { UserError } from '../shared/errors.ts';
import { apiConnectionSchema, jobSchema, serviceSchema } from '../shared/schemas.ts';

const stateSchema = z.object({ services: z.array(serviceSchema).default([]), jobs: z.array(jobSchema), connections: z.array(apiConnectionSchema) });
export type State = z.infer<typeof stateSchema>;

/** 데이터 저장소. 키 원문은 넣지 않는다. */
export interface Store {
  load(): State;
  save(state: State): void;
}

/** 운영체제가 정한 사용자별 앱 데이터 폴더. 작업용 Chrome 프로필도 여기에 둔다. */
export function dataDir(): string {
  const home = os.homedir();
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'api-console');
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'api-console');
  return path.join(process.env.XDG_DATA_HOME ?? path.join(home, '.local', 'share'), 'api-console');
}

export class JsonStore implements Store {
  readonly #file: string;

  constructor(file: string) {
    this.#file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  }

  load(): State {
    if (!fs.existsSync(this.#file)) return { services: [], jobs: [], connections: [] };
    try {
      return stateSchema.parse(JSON.parse(fs.readFileSync(this.#file, 'utf8')));
    } catch {
      // 덮어써서 기록을 잃지 않도록 멈춘다.
      throw new UserError(`데이터 파일을 읽을 수 없습니다. 파일을 확인하거나 다른 곳으로 옮긴 뒤 다시 실행해 주세요: ${this.#file}`);
    }
  }

  /** 쓰는 도중 멈춰도 파일이 깨지지 않게 임시 파일을 만든 뒤 바꾼다. */
  save(state: State): void {
    const temp = `${this.#file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(stateSchema.parse(state), null, 2), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temp, this.#file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
}
