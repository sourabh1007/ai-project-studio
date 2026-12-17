/**
 * Optional live smoke for the real CLIs. Skipped unless `CW_LIVE_CLI` names a
 * provider (copilot | agency | claude) whose executable resolves on this host.
 * Thin IO only (real processes, real credentials, billable turn), so it is
 * never part of the coverage gate. Usage:
 *   CW_LIVE_CLI=copilot npx vitest run src/provider/provider-live-smoke.test.ts
 * `CW_LIVE_CLI_TIMEOUT_MS` (default 120000) bounds each CLI invocation.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClock } from '../kernel/clock.js';
import type { Logger } from '../kernel/logger.js';
import { resolveExecutable } from '../terminal/executable-resolver.js';
import { createProcessSpawner } from './process-kernel/process-spawner.js';
import type { ProcessSpawner } from './process-kernel/process-spawner.js';
import type { IAIProvider } from './provider-contract.js';
import type { Command } from './copilot-adapter/copilot-cmd-builder.js';
import type { CliSessionStore } from './cli-store/cli-session-store.js';
import { copilotDefaults } from './copilot-adapter/config.js';
import { createCopilotProvider } from './copilot-adapter/copilot-provider.js';
import { resolveCopilotNativeCommand, resolveCopilotNpmNativeExecutable } from './copilot-adapter/copilot-native-command.js';
import { agencyDefaults } from './agency-adapter/config.js';
import { createAgencyProvider } from './agency-adapter/agency-provider.js';
import { resolveAgencyNativeCopilot } from './agency-adapter/agency-env-mapper.js';
import { claudeDefaults } from './claude-adapter/config.js';
import { createClaudeProvider } from './claude-adapter/claude-provider.js';

const LIVE = process.env.CW_LIVE_CLI?.trim().toLowerCase();
const TIMEOUT_MS = Number(process.env.CW_LIVE_CLI_TIMEOUT_MS ?? 120_000);
const env = process.env as Record<string, string | undefined>;
const silent: Logger = { error() {}, warn() {}, info() {}, debug() {} };

interface LiveTarget {
  id: string;
  executable: string;
  model: string;
  launch(command: Command): Command;
  create(spawner: ProcessSpawner): IAIProvider;
}

const direct = (command: Command): Command => ({ ...command, command: resolveExecutable(command.command) });

const targets: LiveTarget[] = [
  {
    id: 'copilot', executable: copilotDefaults.executable, model: copilotDefaults.defaultModel,
    launch: resolveCopilotNativeCommand,
    create: (spawner) => createCopilotProvider(copilotDefaults, {
      spawner, baseEnv: env, mcpPolicy: 'native', resolveCommand: resolveCopilotNativeCommand,
    }),
  },
  {
    id: 'agency', executable: agencyDefaults.executable, model: agencyDefaults.defaultModel,
    launch: direct,
    create: (spawner) => createAgencyProvider({ ...agencyDefaults, executable: resolveExecutable(agencyDefaults.executable) }, {
      spawner, baseEnv: env, mcpPolicy: 'native',
      importStore: { listImportable: () => [] } as unknown as CliSessionStore,
      nativeCopilot: () => resolveAgencyNativeCopilot(env.PATH ?? '', {
        isWindows: process.platform === 'win32', fileExists: existsSync, nativeFromNpm: resolveCopilotNpmNativeExecutable,
      }),
    }),
  },
  {
    id: 'claude', executable: claudeDefaults.executable, model: claudeDefaults.defaultModel,
    launch: direct,
    create: (spawner) => createClaudeProvider({ ...claudeDefaults, executable: resolveExecutable(claudeDefaults.executable) }, {
      spawner, baseEnv: env, logger: silent, mcpPolicy: 'native',
    }),
  },
];

function run(command: Command): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command.command, command.args, {
      timeout: TIMEOUT_MS, shell: false, windowsHide: true, encoding: 'utf8', maxBuffer: 1_048_576,
    }, (error, stdout, stderr) => (error ? reject(error) : resolve(`${stdout}${stderr}`)));
  });
}

for (const target of targets) {
  const resolved = resolveExecutable(target.executable);
  const runnable = existsSync(resolved) && (target.id === 'copilot' || !/\.(?:cmd|bat)$/i.test(resolved));
  describe.skipIf(LIVE !== target.id || !runnable)(`${target.id} live CLI smoke`, () => {
    let scratch = '';
    beforeAll(() => { scratch = mkdtempSync(join(process.cwd(), `.live-smoke-${target.id}-`)); });
    afterAll(() => rmSync(scratch, { recursive: true, force: true }));

    it('prints its version', async () => {
      expect(await run(target.launch({ command: target.executable, args: ['--version'] }))).toMatch(/\d+\.\d+\.\d+/);
    }, TIMEOUT_MS + 5_000);

    it('prints its help', async () => {
      expect((await run(target.launch({ command: target.executable, args: ['--help'] }))).trim()).not.toBe('');
    }, TIMEOUT_MS + 5_000);

    it('answers one trivial text-only headless prompt', async () => {
      const provider = target.create(createProcessSpawner(createClock()));
      const session = provider.startSession({
        sessionId: randomUUID(), featureId: 'live-smoke', prompt: 'Reply with exactly the word OK and nothing else.',
        model: target.model, kind: 'meta', noTools: true, otelFilePath: join(scratch, 'usage.jsonl'), cwd: scratch,
      });
      const stdout: string[] = [];
      session.onEvent((event) => { if (event.type === 'stdout') stdout.push(event.line); });
      const timer = setTimeout(() => session.kill(), TIMEOUT_MS);
      const code = await session.done;
      clearTimeout(timer);
      expect(code).toBe(0);
      expect(stdout.join('\n')).toMatch(/\bOK\b/i);
    }, TIMEOUT_MS + 10_000);
  });
}
