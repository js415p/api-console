import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['test/{unit,flow}/**/*.test.ts'], testTimeout: 60_000 },
});
