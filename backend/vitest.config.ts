import { defineConfig } from 'vitest/config';

/**
 * `node:sqlite` is a newer Node builtin that this Vite version does not know
 * about. Route imports through a virtual shim that loads the real native
 * module via createRequire, bypassing Vite's builtin resolution.
 */
const NODE_SQLITE_SHIM = '\0node-sqlite-shim';
const externalizeNodeSqlite = {
  name: 'externalize-node-sqlite',
  enforce: 'pre' as const,
  resolveId(id: string) {
    if (id === 'node:sqlite' || id === 'sqlite') {
      return NODE_SQLITE_SHIM;
    }
    return null;
  },
  load(id: string) {
    if (id === NODE_SQLITE_SHIM) {
      return [
        "import { createRequire } from 'node:module';",
        'const require = createRequire(import.meta.url);',
        "const sqlite = require('node:sqlite');",
        'export const DatabaseSync = sqlite.DatabaseSync;',
        'export const StatementSync = sqlite.StatementSync;',
        'export default sqlite;',
      ].join('\n');
    }
    return null;
  },
};

export default defineConfig({
  plugins: [externalizeNodeSqlite],
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        'src/main.ts',
        'src/**/index.ts',
        // IO/native adapters: exercised via e2e, not unit tests (like main.ts).
        'src/resource-pressure/system-resource-sampler.ts',
        'src/resources/resources-node-adapter.ts',
        'src/text-attachments/text-attachments-fs-adapter.ts',
        'src/terminal/node-pty-spawner.ts',
        'src/terminal/windows-elevation-adapter.ts',
        'src/terminal/bootstrap-instructions-file-adapter.ts',
        'src/plan-usage/pty-plan-usage-probe.ts',
        'src/meta/model-catalog/acp-model-catalog-probe.ts',
        'src/terminal/terminal-ws-server.ts',
        'src/repository-context/git-repository-adapter.ts',
        'src/repository-context/filesystem-evidence-adapter.ts',
        'src/repository-context/temporary-prompt-file-adapter.ts',
        'src/repo-insights/repo-insights-git-adapter.ts',
        'src/pr-review/change-graph-worker-adapter.ts',
        'src/kernel/loop-watchdog-worker-adapter.ts',
          'src/usage-summary/usage-summary-worker-adapter.ts',
        'src/working-changes/document-text-worker-adapter.ts',
        'src/working-changes/working-changes-fs-adapter.ts',
      'src/session-graphs/project-scan-worker-adapter.ts',
        'src/feature/feature-branch-git-adapter.ts',
        'src/mcp/mcp-config-file-adapter.ts',
        'src/config/early-config-file-adapter.ts',
        'src/mcp/mcp-tool-inspector-adapter.ts',
        'src/mcp/mcp-review-read-adapter.ts',
        'src/mcp/mcp-tool-session-adapter.ts',
        'src/copilot-history/copilot-live-prompt-fs-adapter.ts',
        'src/logging/log-writer-worker-entry.ts',
        'src/meta/acp/acp-process-adapter.ts',
        'src/automation/shell-executor-adapter.ts',
        'src/automation/http-probe-adapter.ts',
        'src/provider/microsoft-network-probe.ts',
        'src/automation/ci-pipeline-probe-adapter.ts',
        'src/automation/mcp/studio-mcp-server.ts',
        // IO/process entry: the MCP launch proxy spawns a child and wires stdio;
        // its pure accounting (meter), config wrap and report builder are unit
        // tested, but the spawn wiring is exercised e2e like other adapters.
        'src/mcp/mcp-proxy.ts',
        // Eval harness process entries: the replay entry only binds process IO,
        // and the live adapter spawns real CLI providers (never run in PR CI).
        // Their orchestration lives in the unit-tested eval-commands.ts.
        'src/evals/eval-replay-cli.ts',
        'src/evals/eval-live-cli.ts',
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
