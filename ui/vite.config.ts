import { configDefaults, defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const backendUrl = process.env.VITE_BACKEND_URL ?? 'http://127.0.0.1:4319';

export default defineConfig({
  base: './',
  plugins: [react()],
  // The change-graph layout runs in a module worker (`new Worker(url, { type:
  // 'module' })`). Vite's default `worker.format` is 'iife', which emits a
  // classic script that a module worker can fail to load in the packaged build
  // — freezing every layout recompute (expand/zoom). Emit an ES worker so the
  // built file matches how it's instantiated.
  worker: {
    format: 'es',
  },
  build: {
    // Open desktop windows still reference the previous build's hashed chunks.
    // Preserve those assets when rebuilding the UI while the app is running.
    emptyOutDir: false,
    rollupOptions: {
      output: {
        // Keep shared React code separate so loading the app does not also
        // pull in the charts vendor chunk, and each chunk stays below 500 kB.
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          const modulePath = id.replaceAll('\\', '/');
          if (modulePath.includes('commonjsHelpers')) return 'vendor-runtime';
          if (/\/node_modules\/(react|react-dom|react-is|scheduler|use-sync-external-store)\//.test(modulePath)) {
            return 'react';
          }
          if (/\/node_modules\/recharts\//.test(modulePath)) return 'recharts';
          if (/\/node_modules\/@xterm\//.test(modulePath)) return 'xterm';
        },
      },
    },
  },
  server: {
    port: Number(process.env.VITE_PORT ?? 5173),
    proxy: {
      '/api': { target: backendUrl, changeOrigin: true, ws: true },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    // Render-performance budgets run separately (vitest.perf.config.ts).
    exclude: [...configDefaults.exclude, 'src/perf/**'],
    // Shared CI runners (notably Intel macOS) run the heavy jsdom suites several
    // times slower than a workstation; keep the 5s default locally.
    // Full-source coverage instrumentation makes CI runners much slower.
    testTimeout: process.env.CI ? 60_000 : 5_000,
    // One CI-only retry absorbs rare timing flakes on overloaded shared runners;
    // a genuine failure still fails twice. Local runs never retry.
    retry: process.env.CI ? 1 : 0,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      // Every non-test UI source file is gated at 100%; only the explicit
      // exclusions below are out of scope.
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        // Test files, shared test setup and the separately-run perf budgets.
        'src/**/*.test.{ts,tsx}',
        'src/test-setup.ts',
        'src/perf/**',
        // Browser bootstrap: mounts <App/> into the real document; nothing to unit test.
        'src/main.tsx',
        // Type-only modules (declarations and interfaces; no executable code).
        'src/**/*.d.ts',
        'src/agent-host/agent-ui-contract.ts',
        'src/features/**/*-types.ts',
        // Legacy, unmounted UI (see AGENTS.md); not part of the shipped app.
        'src/features/feature-board/**',
        'src/features/feature-detail/**',
        'src/features/session-panel/**',
      ],
      thresholds: {
        lines: 100,
        functions: 100,
        branches: 100,
        statements: 100,
      },
    },
  },
});
