import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/web/test/*.test.ts'],
    testTimeout: 120_000, // only there to stop a test that hangs: on a busy Windows machine, one second of work can take more than 30
    hookTimeout: 30_000, // starting a server is slow when every suite runs at once
  },
});
