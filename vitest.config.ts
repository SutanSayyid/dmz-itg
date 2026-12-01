import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.ts'],
    setupFiles: ['tests/helpers/load-env.ts'],
    // DB tests share one test database; run files one at a time so they cannot interfere.
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
