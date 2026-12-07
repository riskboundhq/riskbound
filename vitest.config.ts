import { defineConfig } from 'vitest/config';

// Core logic is plain TypeScript with no framework decorators, so tests
// build services directly and need no Nest container.
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    // ee/test holds the Enterprise tests. With ee/ deleted, only test/ runs.
    include: ['test/**/*.spec.ts', 'ee/test/**/*.spec.ts'],
    // sdk/, gateway/ and dashboard/ are separate packages.
    exclude: ['sdk/**', 'gateway/**', 'dashboard/**', 'node_modules/**', 'dist/**'],
    clearMocks: true,
    restoreMocks: true,
    testTimeout: 20000,
    // A beforeAll that starts the whole API runs every migration first.
    // With all files running at once that can pass the default of 10 s.
    hookTimeout: 30000,
  },
});
