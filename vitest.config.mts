import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Most suites are pure logic; only files that need a DOM opt in with
    // `// @vitest-environment jsdom` at the top. This avoids creating a jsdom
    // per file (which used to dominate the run time).
    environment: 'node',
    // Cap parallel workers so a low-memory machine does not OOM while several
    // jsdom environments are alive.
    maxWorkers: 4,
    // The jsdom Screen scenario is long; parallel environment setup can exceed the 5 s default.
    testTimeout: 20_000,
    include: ['tests/unit/**/*.test.ts'],
    exclude: ['node_modules/**', 'out/**', 'dist/**', 'release/**', 'reference/**', 'tests/e2e/**'],
    restoreMocks: true,
  },
});


