import fs from 'node:fs';
import path from 'node:path';

const normalize = (raw) => {
  try {
    return /%[0-9A-F]{2}/i.test(raw) ? decodeURIComponent(raw) : raw;
  } catch {
    return raw;
  }
};

// 화면 글자에서 키 후보를 찾습니다. Encoding/Decoding 키는 같은 키이므로 하나로 합칩니다.
export function findKeys(site, text) {
  const found = new Set();
  for (const pattern of site.keyPatterns) {
    for (const [match] of text.matchAll(pattern)) found.add(normalize(match));
  }
  return [...found];
}

export function readEnv(file, name) {
  if (!fs.existsSync(file)) return null;
  const line = fs.readFileSync(file, 'utf8').split(/\r?\n/).find((l) => l.startsWith(`${name}=`));
  return line ? line.slice(name.length + 1).trim().replace(/^(["'])(.*)\1$/, '$2') : null;
}

export function writeEnv(file, name, value) {
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r?\n$/, '').split(/\r?\n/) : [];
  const entry = `${name}="${value}"`;
  const at = lines.findIndex((l) => l.startsWith(`${name}=`));
  if (at >= 0) lines[at] = entry;
  else lines.push(entry);
  fs.writeFileSync(file, `${lines.filter((l, i) => l || i).join('\n')}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  ignoreEnv(path.dirname(file), path.basename(file));
}

function ignoreEnv(dir, name) {
  const file = path.join(dir, '.gitignore');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (text.split(/\r?\n/).some((l) => l.trim() === name)) return;
  fs.writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${name}\n`);
}
