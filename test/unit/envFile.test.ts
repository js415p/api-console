import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exportToEnv, readEnvValue } from '../../src/secrets/envFile.ts';

const KEY = 'fake+Key/12==';
let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-console-'));
  file = path.join(dir, '.env');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const read = (name = '.env') => fs.readFileSync(path.join(dir, name), 'utf8');

describe('UNIT-14 .env에 추가', () => {
  it('파일이 없으면 만들고 .gitignore에도 넣는다', () => {
    expect(exportToEnv({ file, name: 'MY_KEY', value: KEY })).toBe('written');
    expect(read()).toBe(`MY_KEY=${KEY}\n`);
    expect(read('.gitignore')).toBe('.env\n');
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(dir).sort()).toEqual(['.env', '.gitignore']);
  });
  it('기존 값, 주석, 빈 줄, 줄바꿈 방식을 유지한다', () => {
    fs.writeFileSync(file, '# 설정\r\nA=1\r\n\r\nB="2" # 메모');
    fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules');
    exportToEnv({ file, name: 'MY_KEY', value: KEY });
    expect(read()).toBe(`# 설정\r\nA=1\r\n\r\nB="2" # 메모\r\nMY_KEY=${KEY}\r\n`);
    expect(read('.gitignore')).toBe('node_modules\n.env\n');
  });
  it('이미 무시 중이면 .gitignore를 바꾸지 않고, 뒤에서 풀렸으면 다시 넣는다', () => {
    fs.writeFileSync(path.join(dir, '.gitignore'), '.env*\n');
    exportToEnv({ file, name: 'K', value: '1' });
    expect(read('.gitignore')).toBe('.env*\n');
    fs.writeFileSync(path.join(dir, '.gitignore'), '.env\n!.env\n');
    exportToEnv({ file, name: 'K2', value: '1' });
    expect(read('.gitignore')).toBe('.env\n!.env\n.env\n');
  });
  it('특수문자가 있는 값은 따옴표로 감싸고 그대로 읽힌다', () => {
    for (const [i, value] of ['a b#c', 'a$b', `it's`, 'a"b'].entries()) {
      exportToEnv({ file, name: `K${i}`, value });
      expect(readEnvValue(file, `K${i}`)).toBe(value);
    }
  });
});

describe('UNIT-15 거절과 덮어쓰기', () => {
  it('줄바꿈이 있는 키는 거절하고 파일을 건드리지 않는다', () => {
    for (const value of ['a\nEVIL=1', 'a\r', 'a\0', '']) {
      expect(() => exportToEnv({ file, name: 'K', value })).toThrow();
    }
    expect(fs.readdirSync(dir)).toEqual([]);
  });
  it('오류 문구에 값을 넣지 않는다', () => {
    try {
      exportToEnv({ file, name: 'K', value: 'secretvalue\n' });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain('secretvalue');
    }
  });
  it('이름이 잘못되면 거절한다', () => {
    for (const name of ['A B', '1A', 'A=B', '']) expect(() => exportToEnv({ file, name, value: 'x' })).toThrow();
  });
  it('같은 이름이 있으면 바꾸지 않고 알리며, 확인받은 뒤에만 바꾼다', () => {
    const before = 'A=1\nexport K = "old"\nKK=2\n';
    fs.writeFileSync(file, before);
    expect(exportToEnv({ file, name: 'K', value: 'new' })).toBe('needs_confirmation');
    expect(read()).toBe(before);
    expect(exportToEnv({ file, name: 'K', value: 'new', overwrite: true })).toBe('written');
    expect(read()).toBe('A=1\nexport K=new\nKK=2\n');
    expect(exportToEnv({ file, name: 'K', value: 'new' })).toBe('unchanged');
  });
});
