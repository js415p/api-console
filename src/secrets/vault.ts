// 작업별 메모리 보관함(docs/SECURITY.md 3장). 원문은 여기에만 있고 파일이나 로그로 나가지 않는다.

/** URL 인코딩을 풀어 원문 형태로 맞춘다. 두 번 인코딩된 값까지 푼다. */
export function canonical(raw: string): string {
  let value = raw;
  for (let i = 0; i < 3 && /%[0-9A-F]{2}/i.test(value); i++) {
    try {
      value = decodeURIComponent(value);
    } catch {
      break;
    }
  }
  return value;
}

// 글자마다 원문, 인코딩, 이중 인코딩, 역슬래시 표기를 모두 같은 것으로 본다.
function anyForm(secret: string): RegExp {
  const source = [...secret].map((ch) => {
    if (/[A-Za-z0-9]/.test(ch)) return ch;
    const hex = [...new TextEncoder().encode(ch)].map((b) => b.toString(16).padStart(2, '0'));
    const encoded = hex.map((h) => `%(?:25)?${h.replace(/[a-f]/g, (c) => `[${c}${c.toUpperCase()}]`)}`).join('');
    return `(?:\\\\?${ch.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')}|${encoded})`;
  }).join('');
  return new RegExp(source, 'g');
}

interface Entry { ref: string; value: string; pattern: RegExp }

export class SecretVault {
  // # 필드라서 JSON.stringify나 console.log에 원문이 나오지 않는다.
  #entries: Entry[] = [];

  get size(): number {
    return this.#entries.length;
  }

  /** 값을 넣고 자리표시를 돌려준다. 같은 값은 표기가 달라도 같은 번호를 쓴다. */
  register(raw: string): string {
    const value = canonical(raw);
    if (!value) throw new Error('빈 값은 보관할 수 없습니다.');
    const known = this.#entries.find((e) => e.value === value);
    if (known) return known.ref;
    const ref = `[SECRET_${this.#entries.length + 1}]`;
    this.#entries.push({ ref, value, pattern: anyForm(value) });
    return ref;
  }

  /** 키 저장소에 넣을 때만 쓴다. 결과를 모델이나 로그에 보내지 않는다. */
  reveal(ref: string): string | undefined {
    return this.#entries.find((e) => e.ref === ref)?.value;
  }

  /** 이미 아는 값을 모두 자리표시로 바꾼다. 다른 값을 포함하는 긴 값부터 바꾼다. */
  mask(text: string): string {
    return [...this.#entries]
      .sort((a, b) => b.value.length - a.value.length)
      .reduce((out, e) => out.replace(e.pattern, () => e.ref), text);
  }

  clear(): void {
    this.#entries = [];
  }
}
