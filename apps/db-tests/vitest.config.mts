import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      // Read the enums from source, so the tests need no build.
      '@xjobs/database/enums': join(
        import.meta.dirname,
        '../../libs/database/src/enums/index.ts',
      ),
      // The shared send fit cases from source: no build in CI.
      '@xjobs/database/matches': join(
        import.meta.dirname,
        '../../libs/database/src/matches/index.ts',
      ),
      // The shared email cases from source too: CI runs these tests without a build.
      '@xjobs/email': join(
        import.meta.dirname,
        '../../libs/email/src/index.ts',
      ),
    },
  },
  test: {
    name: '@xjobs/db-tests',
    globals: true,
    environment: 'node',
    include: ['src/**/*.spec.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
