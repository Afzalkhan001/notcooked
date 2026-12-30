import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/web/test/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000, // starting a server is slow when every suite runs at once
  },
});
