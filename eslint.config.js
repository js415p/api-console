import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

// docs/ARCHITECTURE.md 3장의 의존 방향: server → jobs → agent → browser, secrets → shared
const forbid = (folder, others) => ({
  files: [`src/${folder}/**/*.ts`],
  rules: {
    'no-restricted-imports': ['error', {
      patterns: [{ group: others.map((o) => `**/${o}/**`), message: '의존 방향을 거스르는 가져오기입니다. docs/ARCHITECTURE.md 3장을 보세요.' }],
    }],
  },
});

export default defineConfig(
  { ignores: ['reference/**', 'node_modules/**', 'dist/**', 'data/**'] },
  js.configs.recommended,
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
  },
  { files: ['test/panel/*.js'], languageOptions: { globals: { document: 'readonly', location: 'readonly', WebSocket: 'readonly' } } },
  { files: ['scripts/**/*.mjs'], languageOptions: { globals: { console: 'readonly', process: 'readonly' } } },
  forbid('shared', ['agent', 'browser', 'secrets', 'jobs', 'server', 'store']),
  forbid('browser', ['agent', 'secrets', 'jobs', 'server', 'store']),
  forbid('secrets', ['agent', 'browser', 'jobs', 'server', 'store']),
  forbid('agent', ['jobs', 'server', 'store']),
  forbid('jobs', ['server']),
);
