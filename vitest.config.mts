import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['tests/unit/**/*.test.ts'],
    exclude: ['node_modules/**', 'out/**', 'dist/**', 'release/**', 'reference/**', 'tests/e2e/**'],
    restoreMocks: true,
    testTimeout: 30000,
  },
});
