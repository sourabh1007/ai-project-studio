import { configDefaults, defineConfig } from 'vitest/config';
import base from './vite.config.js';

// Render-performance budgets (`npm run perf --workspace ui`). Kept out of the
// unit suite and its coverage gate: timings need an uncontended single worker
// and generous, CI-stable limits rather than line coverage.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ['src/perf/**/*.perf.test.tsx'],
    exclude: configDefaults.exclude,
    fileParallelism: false,
    testTimeout: 120_000,
    coverage: { enabled: false },
  },
});
