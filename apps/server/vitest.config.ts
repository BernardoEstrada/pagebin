import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // SWC keeps Nest's legacy decorators and decorator metadata working in tests.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20_000,
    // Every test file shares the one Postgres database, so they can't run at the same time.
    fileParallelism: !process.env.TEST_DATABASE_URL,
  },
});
