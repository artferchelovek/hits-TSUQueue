import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.integration.ts'], environment: 'node',
    testTimeout: 15_000, hookTimeout: 30_000,
    env: { NODE_ENV: 'test', DATABASE_URL: 'postgresql://tsu:tsu@localhost:5432/tsuqueue', SESSION_SECRET: 'integration-test-secret-not-production' },
  },
});
