import { AsyncEntry } from '@napi-rs/keyring';
import { UserError } from '../shared/errors.ts';

/** 키 원문을 보관하는 곳. 데이터 파일에는 ref만 남긴다. */
export interface KeyStore {
  save(ref: string, value: string): Promise<void>;
  read(ref: string): Promise<string | null>;
  delete(ref: string): Promise<void>;
}

const SERVICE = 'api-console';

/** macOS 키체인, Windows 자격 증명 관리자. 쓸 수 없으면 파일로 대신하지 않고 실패한다. */
export class OsKeyStore implements KeyStore {
  // Linux의 커널 키링은 재부팅하면 사라지므로 Secret Service만 쓴다.
  #entry(ref: string): AsyncEntry {
    return new AsyncEntry(SERVICE, ref, { linux: { store: 'secret-service' } });
  }

  async #run<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch {
      // 원래 오류에 값이 섞여 있을 수 있어 붙이지 않는다.
      throw new UserError('운영체제 보안 저장소를 쓸 수 없습니다. 키체인이나 자격 증명 관리자가 잠겨 있지 않은지 확인해 주세요.');
    }
  }

  save(ref: string, value: string): Promise<void> {
    return this.#run(() => this.#entry(ref).setPassword(value));
  }

  read(ref: string): Promise<string | null> {
    return this.#run(async () => (await this.#entry(ref).getPassword()) ?? null);
  }

  delete(ref: string): Promise<void> {
    return this.#run(async () => { await this.#entry(ref).deleteCredential(); });
  }
}
