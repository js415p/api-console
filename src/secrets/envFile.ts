import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { envNameSchema } from '../shared/schemas.ts';
import { UserError } from '../shared/errors.ts';

// .env 내보내기(docs/SECURITY.md 7장). 경로는 사용자가 정한 값이어야 하며 에이전트가 정할 수 없다.

export type ExportResult = 'written' | 'unchanged' | 'needs_confirmation';

const readIfExists = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
const eolOf = (text: string) => (text.includes('\r\n') ? '\r\n' : '\n');

// 이름은 envNameSchema를 통과한 값이라 정규식에 그대로 넣어도 된다. 같은 이름이 여러 줄이면 dotenv처럼 마지막 줄이 유효하다.
function findLine(lines: string[], name: string) {
  const pattern = new RegExp(`^(\\uFEFF?\\s*(?:export\\s+)?)${name}\\s*=(.*)$`);
  for (let index = lines.length - 1; index >= 0; index--) {
    const match = pattern.exec(lines[index] ?? '');
    if (match) return { index, prefix: match[1] ?? '', raw: (match[2] ?? '').trim() };
  }
  return null;
}

function unquote(raw: string): string {
  const quoted = /^(["'`])(.*?)\1\s*(?:#.*)?$/.exec(raw);
  return quoted ? (quoted[2] ?? '') : raw.replace(/\s+#.*$/, '');
}

function quote(value: string): string {
  if (/^[\w+/=%.:~-]+$/.test(value)) return value;
  // 작은따옴표 안에서는 $와 역슬래시가 해석되지 않는다.
  if (!value.includes("'")) return `'${value}'`;
  if (!/["\\$`]/.test(value)) return `"${value}"`;
  throw new UserError('.env에 안전하게 적을 수 없는 문자가 들어 있습니다.');
}

export function readEnvValue(file: string, name: string): string | null {
  const found = findLine(readIfExists(file).split(/\r?\n/), envNameSchema.parse(name));
  return found ? unquote(found.raw) : null;
}

/** 같은 이름이 있으면 바꾸지 않고 needs_confirmation을 돌려준다. 확인받은 뒤 overwrite로 다시 부른다. */
export function exportToEnv(input: { file: string; name: string; value: string; overwrite?: boolean }): ExportResult {
  const { value, overwrite = false } = input;
  const name = envNameSchema.parse(input.name);
  if (!value || /\p{Cc}/u.test(value)) throw new UserError('비어 있거나 줄바꿈 같은 제어 문자가 든 값은 내보낼 수 없습니다.');
  const written = quote(value);

  const text = readIfExists(input.file);
  const eol = eolOf(text);
  const lines = text ? text.replace(/\r?\n$/, '').split(/\r?\n/) : [];
  const found = findLine(lines, name);
  const same = found !== null && unquote(found.raw) === value;
  if (found && !same && !overwrite) return 'needs_confirmation';

  // 키를 쓰기 전에 먼저 무시 목록에 넣는다.
  ensureIgnored(input.file);
  if (same) return 'unchanged';
  if (found) lines[found.index] = `${found.prefix}${name}=${written}`;
  else lines.push(`${name}=${written}`);
  writePrivate(input.file, lines.join(eol) + eol);
  return 'written';
}

// 쓰는 도중 멈춰도 기존 .env가 깨지지 않게 임시 파일을 만든 뒤 바꾼다.
function writePrivate(file: string, text: string) {
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, text, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function ensureIgnored(envFile: string) {
  const file = path.join(path.dirname(envFile), '.gitignore');
  const name = path.basename(envFile).replace(/[\\*?[\]#! ]/g, '\\$&');
  const text = readIfExists(file);
  const forms = [name, `/${name}`, `${name}*`];
  // 뒤에 나온 줄이 이기므로 !.env로 다시 풀렸는지도 본다.
  const ignored = text.split(/\r?\n/).reduce((state, line) => {
    const rule = line.trim();
    if (forms.includes(rule)) return true;
    return rule.startsWith('!') && forms.includes(rule.slice(1)) ? false : state;
  }, false);
  if (ignored) return;
  const eol = eolOf(text);
  fs.writeFileSync(file, `${text}${text && !text.endsWith('\n') ? eol : ''}${name}${eol}`);
}
