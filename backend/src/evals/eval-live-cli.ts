/**
 * Thin IO adapter for `npm run eval:live`: wires a real CLI provider (built by
 * the same factories main.ts uses) into the pure live command. Excluded from
 * coverage like other process adapters; never run in PR CI.
 *
 * Each prompt runs as a one-shot, tool-free `meta` session through the
 * provider's own `startSession`, and the reply is extracted with the
 * production meta-response extractor. Native MCP policy is used, so the CLI's
 * own configuration and sign-in apply; Studio never handles credentials.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClock } from '../kernel/clock.js';
import type { Logger } from '../kernel/logger.js';
import { metaDefaults } from '../meta/config.js';
import { extractResponseText } from '../meta/meta-response-extractor.js';
import { createAgencyProvider } from '../provider/agency-adapter/agency-provider.js';
import { agencyDefaults } from '../provider/agency-adapter/config.js';
import { claudeProbeCommands, claudeVersionCapabilities, createClaudeProvider, parseClaudeAuthStatus } from '../provider/claude-adapter/claude-provider.js';
import { claudeDefaults } from '../provider/claude-adapter/config.js';
import type { CliSessionStore } from '../provider/cli-store/cli-session-store.js';
import { copilotDefaults } from '../provider/copilot-adapter/config.js';
import { resolveCopilotNativeCommand } from '../provider/copilot-adapter/copilot-native-command.js';
import { createCopilotProvider } from '../provider/copilot-adapter/copilot-provider.js';
import { createProcessSpawner } from '../provider/process-kernel/process-spawner.js';
import type { IAIProvider } from '../provider/provider-contract.js';
import { resolveExecutable } from '../terminal/executable-resolver.js';
import { runLiveCommand, type EvalProvider, type LiveConnection } from './eval-commands.js';
import type { EvalAi } from './eval-contract.js';

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const reportsDir = resolve(backendRoot, 'evals', 'reports');
const spawner = createProcessSpawner(createClock());
const silentLogger: Logger = { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined };

const installed = (executable: string): boolean => resolveExecutable(executable) !== executable || existsSync(executable);

async function capture(command: string, args: string[]): Promise<{ code: number | null; lines: string[] }> {
  const handle = spawner.spawn({ command: resolveExecutable(command), args, env: process.env as Record<string, string>, stdin: 'ignore' });
  const lines: string[] = [];
  handle.onStdoutLine((line) => lines.push(line));
  return { code: await handle.done, lines };
}

function providerAi(provider: IAIProvider, model: string, timeoutMs: number): EvalAi {
  const otelDir = join(reportsDir, '.otel');
  mkdirSync(otelDir, { recursive: true });
  return async (prompt) => {
    const sessionId = randomUUID();
    const started = Date.now();
    const session = provider.startSession({ sessionId, featureId: 'evals', prompt, model, kind: 'meta',
      otelFilePath: join(otelDir, `${sessionId}.jsonl`), cwd: backendRoot, noTools: true });
    const stdout: string[] = [];
    const stderr: string[] = [];
    session.onEvent((event) => {
      if (event.type === 'stdout') stdout.push(event.line);
      if (event.type === 'stderr') stderr.push(event.line);
    });
    const timer = setTimeout(() => session.kill(), timeoutMs);
    const code = await session.done.finally(() => clearTimeout(timer));
    if (code !== 0) throw new Error(`${provider.id} exited ${code}: ${stderr.slice(-5).join(' ').slice(0, 500)}`);
    return { text: extractResponseText({ sessionId, stdout, stderr, exitCode: code }, metaDefaults.responseTextKeys),
      latencyMs: Date.now() - started };
  };
}

async function build(providerId: EvalProvider): Promise<{ provider: IAIProvider; defaultModel: string } | string> {
  if (providerId === 'copilot') {
    if (!installed(copilotDefaults.executable)) return `the Copilot CLI ("${copilotDefaults.executable}") is not installed or not on PATH`;
    return { defaultModel: copilotDefaults.defaultModel, provider: createCopilotProvider(copilotDefaults, {
      spawner, baseEnv: process.env, resolveCommand: resolveCopilotNativeCommand, mcpPolicy: 'native' }) };
  }
  if (providerId === 'agency') {
    if (!installed(agencyDefaults.executable)) return `the Agency CLI ("${agencyDefaults.executable}") is not installed or not on PATH`;
    return { defaultModel: agencyDefaults.defaultModel, provider: createAgencyProvider(agencyDefaults, {
      spawner, baseEnv: process.env, mcpPolicy: 'native',
      importStore: { listImportable: () => [] } as unknown as CliSessionStore }) };
  }
  if (!installed(claudeDefaults.executable)) return `Claude Code ("${claudeDefaults.executable}") is not installed or not on PATH`;
  const probes = claudeProbeCommands(claudeDefaults);
  const version = await capture(probes.version.command, probes.version.args);
  const capabilities = claudeVersionCapabilities(version.lines.join('\n'));
  if (capabilities.status !== 'supported') return `Claude Code version ${capabilities.version ?? 'unknown'} is not a supported v2 CLI`;
  const auth = parseClaudeAuthStatus((await capture(probes.authStatus.command, probes.authStatus.args)).lines.join(''));
  if (!auth.authenticated) return 'Claude Code is not signed in (run `claude auth login` interactively first)';
  return { defaultModel: claudeDefaults.defaultModel, provider: createClaudeProvider(claudeDefaults, {
    spawner, baseEnv: process.env, logger: silentLogger, authMethod: () => auth.method, mcpPolicy: 'native' }) };
}

async function connect(providerId: EvalProvider, options: { model: string | null; timeoutMs: number }): Promise<LiveConnection> {
  try {
    const built = await build(providerId);
    if (typeof built === 'string') return { ok: false, reason: built };
    const model = options.model ?? built.defaultModel;
    const ai = providerAi(built.provider, model, options.timeoutMs);
    // A one-line probe distinguishes "installed but not signed in / not entitled" from real eval failures.
    const probe = await ai('Reply with exactly the word OK and nothing else.');
    if (!probe.text.trim()) return { ok: false, reason: `${providerId} returned no output to a probe prompt (is the CLI signed in?)` };
    return { ok: true, ai, describe: `${providerId} (model ${model})` };
  } catch (error) {
    return { ok: false, reason: `${providerId} could not answer a probe prompt (is the CLI signed in?): ${(error as Error).message}` };
  }
}

process.exitCode = await runLiveCommand(process.argv.slice(2), {
  datasetsDir: resolve(backendRoot, 'evals', 'datasets'),
  reportsDir,
  print: (text) => process.stdout.write(text),
  connect,
});
