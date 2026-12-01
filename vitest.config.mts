import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    // The jsdom Screen scenario is long; parallel environment setup can exceed the 5 s default.
    testTimeout: 20_000,
    include: ['tests/unit/**/*.test.ts'],
    exclude: ['node_modules/**', 'out/**', 'dist/**', 'release/**', 'reference/**', 'tests/e2e/**'],
    restoreMocks: true,
  },
});
