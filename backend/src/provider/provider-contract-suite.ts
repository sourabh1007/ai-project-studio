/**
 * Shared contract every CLI adapter behind {@link IAIProvider} must pass. Used
 * only from `<adapter>/<adapter>.contract.test.ts`; adapters supply a factory
 * that wires them as `main.ts` does and recorded fixtures under
 * `provider/__fixtures__/<provider>/`. See docs/adding-a-provider.md.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Logger } from '../kernel/logger.js';
import { ValidationError } from '../kernel/error-types.js';
import { classifyMetaFailure, type MetaFailureKind } from '../meta/meta-failure.js';
import type { HeadlessMcpPolicy, IAIProvider, InteractiveCommand, ModelInfo, SessionEvent, SessionSpec } from './provider-contract.js';
import type { ProcessHandle, ProcessSpawner, SpawnRequest } from './process-kernel/process-spawner.js';
import { createProviderRegistry } from './provider-registry.js';

export const CONTRACT_PLATFORMS = ['win32', 'darwin', 'linux'] as const;
export type ContractPlatform = (typeof CONTRACT_PLATFORMS)[number];

/** Planted in every credential env var the adapter declares; must never reach argv or logs. */
export const CONTRACT_SECRET = 'cw-contract-secret-7d41e2b9';
export const CONTRACT_SESSION_ID = '3f2b8c1e-9a4d-4e6f-8b1a-2c3d4e5f6a7b';
export const CONTRACT_FEATURE_ID = 'feature-contract';
export const CONTRACT_MCP_SERVERS: readonly string[] = ['corp-search', 'plugin:tracker'];
export const CONTRACT_EFFORT_ARGS: readonly string[] = ['--reasoning-effort', 'none'];
export const CONTRACT_PATH: Readonly<Record<ContractPlatform, string>> = {
  win32: 'C:\\Windows\\System32;C:\\tools',
  darwin: '/usr/bin:/opt/homebrew/bin',
  linux: '/usr/bin:/usr/local/bin',
};
export const CONTRACT_HOME: Readonly<Record<ContractPlatform, string>> = {
  win32: 'C:\\Users\\dev',
  darwin: '/Users/dev',
  linux: '/home/dev',
};
const CONTRACT_CWD: Readonly<Record<ContractPlatform, string>> = {
  win32: 'C:\\repo',
  darwin: '/Users/dev/repo',
  linux: '/home/dev/repo',
};
const PROMPT = 'Summarise the staged change in one line.';
/** Provider-level privilege escalation is not allowed; elevation is owned by the terminal module. */
const ELEVATION = /^(?:sudo|doas|gsudo|runas|-Verb|--?admin(?:istrator)?|--elevated?|--run-as-admin(?:istrator)?)$/i;
const REQUIRED_FAILURE_CATEGORIES = ['auth', 'quota', 'network', 'unknown'] as const;

/** Everything the suite injects into an adapter; factories wire it like `main.ts`. */
export interface ProviderContractDeps {
  platform: ContractPlatform;
  spawner: ProcessSpawner;
  logger: Logger;
  baseEnv: Record<string, string>;
  mcpPolicy: HeadlessMcpPolicy;
  /** Effective user MCP server names, for adapters that disable them by name. */
  mcpServers: readonly string[];
}

export type ProviderContractFactory = (deps: ProviderContractDeps) => IAIProvider;

export interface ContractInstallPlan {
  command: string;
  args: string[];
}

/** Recorded CLI failure: replayed through `startSession` and classified. */
export interface ContractFailureFixture {
  name: string;
  category: (typeof REQUIRED_FAILURE_CATEGORIES)[number];
  stdout: string[];
  stderr: string[];
  exitCode: number | null;
  kind: MetaFailureKind;
}

export interface ProviderContractFixtures {
  /** Absolute path of `provider/__fixtures__/<provider>/`. */
  dir: string;
  id: string;
  capabilities: IAIProvider['capabilities'];
  /** Command spawned for unresolved executables on every platform. */
  executable: string;
  /** Leading passthrough args, e.g. `['copilot', '--']` for Agency. */
  argPrefix: readonly string[];
  /** Env vars the CLI authenticates with; the suite plants {@link CONTRACT_SECRET} in them. */
  secretEnvKeys: readonly string[];
  model: {
    /** Explicit model id used for every launch. */
    id: string;
    /** Interactive args for `auto`; empty means no `--model` flag. */
    autoArgs: readonly string[];
    /** Must be present in `listModels()`. */
    defaultId: string;
  };
  /** Contiguous args that deny every tool for `noTools` turns. */
  noToolsArgs: readonly string[];
  /** Contiguous args that isolate headless meta MCP for {@link CONTRACT_MCP_SERVERS}. */
  mcpIsolationArgs: readonly string[];
  isolatedHeadless: 'supported' | 'rejected';
  /** Whether a non-UUID `--session-id` is rejected before launch. */
  invalidSessionId: 'rejected' | 'passthrough';
  warm: {
    protocolArgs: readonly string[];
    noToolsArgs: readonly string[];
    isolated: 'supported' | 'rejected';
  } | null;
  /** Directory the adapter must prepend to the child PATH on a platform, if any. */
  pathPrefix(platform: ContractPlatform): string | null;
  usage: {
    file: string;
    expectedFile: string;
    read(text: string): unknown[];
  };
  failuresFile: string;
  modelCatalog: {
    file: string;
    parse(text: string): ModelInfo[];
    expectedIds: readonly string[];
  };
  bootstrap: {
    versionFile: string;
    parseVersion(output: string): string | null;
    expectedVersion: string;
    status(platform: ContractPlatform, probe: { pathEnv: string; home: string; exists(path: string): boolean }): { installed: boolean };
    installCommand(platform: ContractPlatform): Promise<ContractInstallPlan | null>;
  };
}

interface ScriptedProcess {
  handle: ProcessHandle;
  killed: number;
  play(stdout: readonly string[], stderr: readonly string[], exitCode: number | null): void;
}

function scriptedSpawner() {
  const requests: SpawnRequest[] = [];
  const processes: ScriptedProcess[] = [];
  const spawner: ProcessSpawner = {
    spawn(request) {
      requests.push(request);
      const out: ((line: string) => void)[] = [];
      const err: ((line: string) => void)[] = [];
      const exits: ((code: number | null) => void)[] = [];
      let finish!: (code: number | null) => void;
      const done = new Promise<number | null>((resolve) => { finish = resolve; });
      const child: ScriptedProcess = {
        killed: 0,
        handle: {
          onStdoutLine: (cb) => { out.push(cb); },
          onStderrLine: (cb) => { err.push(cb); },
          onExit: (cb) => { exits.push(cb); },
          kill: () => { child.killed += 1; },
          done,
          snapshot: () => ({ phase: 'running' }),
        },
        play(stdout, stderr, exitCode) {
          for (const line of stdout) out.forEach((cb) => cb(line));
          for (const line of stderr) err.forEach((cb) => cb(line));
          exits.forEach((cb) => cb(exitCode));
          finish(exitCode);
        },
      };
      processes.push(child);
      return child.handle;
    },
  };
  return { spawner, requests, processes };
}

function recordingLogger() {
  const records: unknown[] = [];
  const record = (message: string, data?: unknown) => { records.push([message, data]); };
  const logger: Logger = { error: record, warn: record, info: record, debug: record };
  return { logger, records };
}

function indexOfSequence(args: readonly string[], sequence: readonly string[]): number {
  for (let start = 0; start + sequence.length <= args.length; start += 1) {
    if (sequence.every((value, offset) => args[start + offset] === value)) return start;
  }
  return -1;
}

function expectSequence(args: readonly string[], sequence: readonly string[]): void {
  expect(indexOfSequence(args, sequence), `expected [${sequence.join(' ')}] in [${args.join(' ')}]`).toBeGreaterThanOrEqual(0);
}

/**
 * Registers the shared contract for one adapter. Pure test code: every IO
 * edge (process spawning, platform, filesystem probes) is injected or stubbed.
 */
export function describeProviderContract(
  name: string,
  factory: ProviderContractFactory,
  fixtures: ProviderContractFixtures,
): void {
  const fixture = (file: string) => readFileSync(join(fixtures.dir, file), 'utf8');
  const baseEnv = (platform: ContractPlatform) => ({
    PATH: CONTRACT_PATH[platform],
    ...Object.fromEntries(fixtures.secretEnvKeys.map((key) => [key, CONTRACT_SECRET])),
  });
  const harness = (platform: ContractPlatform, mcpPolicy: HeadlessMcpPolicy = 'native') => {
    const spawned = scriptedSpawner();
    const logs = recordingLogger();
    const provider = factory({
      platform, spawner: spawned.spawner, logger: logs.logger, baseEnv: baseEnv(platform),
      mcpPolicy, mcpServers: CONTRACT_MCP_SERVERS,
    });
    return { provider, ...spawned, ...logs };
  };
  const spec = (platform: ContractPlatform, overrides: Partial<SessionSpec> = {}): SessionSpec => ({
    sessionId: CONTRACT_SESSION_ID, featureId: CONTRACT_FEATURE_ID, prompt: PROMPT,
    model: fixtures.model.id, kind: 'dev', otelFilePath: 'usage.jsonl', cwd: CONTRACT_CWD[platform],
    ...overrides,
  });
  const expectLaunch = (platform: ContractPlatform, command: InteractiveCommand | SpawnRequest) => {
    expect(command.command).toBe(fixtures.executable);
    expect(command.args.slice(0, fixtures.argPrefix.length)).toEqual(fixtures.argPrefix);
    for (const arg of [command.command, ...command.args]) {
      expect(arg).not.toContain(CONTRACT_SECRET);
      expect(arg).not.toMatch(ELEVATION);
    }
    expect(command.env.STUDIO_PROVIDER_ID).toBe(fixtures.id);
    expect(command.env.STUDIO_SESSION_ID).toBe(CONTRACT_SESSION_ID);
    expect(command.env.STUDIO_FEATURE_ID).toBe(CONTRACT_FEATURE_ID);
    for (const key of fixtures.secretEnvKeys) expect(command.env[key]).toBe(CONTRACT_SECRET);
    const prefix = fixtures.pathPrefix(platform);
    if (prefix) expect(command.env.PATH.startsWith(`${prefix};`)).toBe(true);
    else expect(command.env.PATH).toBe(CONTRACT_PATH[platform]);
  };

  describe(`${name} provider contract`, () => {
    it('declares a stable identity and capabilities and registers once', () => {
      const { provider } = harness('linux');
      expect(provider.id).toBe(fixtures.id);
      expect(provider.id).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(provider.capabilities).toEqual(fixtures.capabilities);
      const registry = createProviderRegistry();
      registry.register(provider);
      expect(registry.get(fixtures.id)).toBe(provider);
      expect(() => registry.register(harness('linux').provider)).toThrow();
    });

    it('lists its model catalog without launching the CLI', async () => {
      const { provider, requests } = harness('linux');
      const models = await provider.listModels();
      expect(requests).toEqual([]);
      const ids = models.map((model) => model.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toContain(fixtures.model.defaultId);
      for (const model of models) expect(model.label.trim()).not.toBe('');
    });

    it('parses the recorded model catalog and tolerates malformed catalogs', () => {
      expect(fixtures.modelCatalog.parse(fixture(fixtures.modelCatalog.file)).map((model) => model.id))
        .toEqual(fixtures.modelCatalog.expectedIds);
      for (const malformed of ['', 'not json', '{}', '[]', '{"models":null}']) {
        expect(fixtures.modelCatalog.parse(malformed)).toEqual([]);
      }
    });

    it('parses recorded usage telemetry, skipping malformed and partial records', () => {
      const text = fixture(fixtures.usage.file);
      expect(fixtures.usage.read(text)).toEqual(JSON.parse(fixture(fixtures.usage.expectedFile)));
      expect(fixtures.usage.read('')).toEqual([]);
      expect(() => fixtures.usage.read(text.slice(0, Math.floor(text.length / 2)))).not.toThrow();
    });

    it('classifies recorded CLI failures without reporting success or leaking secrets to logs', async () => {
      const failures = JSON.parse(fixture(fixtures.failuresFile)) as ContractFailureFixture[];
      expect(new Set(failures.map((failure) => failure.category))).toEqual(new Set(REQUIRED_FAILURE_CATEGORIES));
      for (const failure of failures) {
        const h = harness('linux');
        const running = h.provider.startSession(spec('linux', { kind: 'meta', noTools: true }));
        const events: SessionEvent[] = [];
        running.onEvent((event) => events.push(event));
        h.processes[0].play(failure.stdout, failure.stderr, failure.exitCode);
        const exit = events.at(-1);
        expect(exit?.type, failure.name).toBe('exit');
        expect(await running.done, failure.name).not.toBe(0);
        expect(exit).toEqual({ type: 'exit', code: await running.done });
        const output = events.flatMap((event) => event.type === 'exit' ? [] : [event.line]).join('\n');
        expect(classifyMetaFailure(output).kind, failure.name).toBe(failure.kind);
        expect(JSON.stringify(h.records)).not.toContain(CONTRACT_SECRET);
        expect(JSON.stringify(h.records)).not.toContain(PROMPT);
        running.kill();
        expect(h.processes[0].killed).toBe(1);
        expect(h.processes[0].handle.snapshot()).toEqual({ phase: 'running' });
      }
    });

    it('reads the installed CLI version from recorded output', () => {
      expect(fixtures.bootstrap.parseVersion(fixture(fixtures.bootstrap.versionFile))).toBe(fixtures.bootstrap.expectedVersion);
      expect(fixtures.bootstrap.parseVersion('')).toBeNull();
    });

    it('installs with a platform-specific, non-elevated command through its bootstrap port', async () => {
      const plans = Object.fromEntries(await Promise.all(CONTRACT_PLATFORMS.map(async (platform) =>
        [platform, await fixtures.bootstrap.installCommand(platform)] as const)));
      expect(plans.darwin).toEqual(plans.linux);
      expect(plans.win32).not.toEqual(plans.linux);
      for (const platform of CONTRACT_PLATFORMS) {
        const plan = plans[platform];
        expect(plan, platform).not.toBeNull();
        expect(plan!.command.trim()).not.toBe('');
        for (const arg of [plan!.command, ...plan!.args]) {
          expect(arg).not.toMatch(ELEVATION);
          expect(arg).not.toContain(CONTRACT_SECRET);
        }
      }
    });

    describe.each(CONTRACT_PLATFORMS)('on %s', (platform) => {
      const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
      beforeEach(() => { Object.defineProperty(process, 'platform', { ...original, value: platform }); });
      afterEach(() => { Object.defineProperty(process, 'platform', original); });

      it('probes installation through its port with platform-native paths', () => {
        const probed: string[] = [];
        const probe = (exists: boolean) => ({
          pathEnv: CONTRACT_PATH[platform], home: CONTRACT_HOME[platform],
          exists: (path: string) => { probed.push(path); return exists; },
        });
        expect(fixtures.bootstrap.status(platform, probe(false))).toMatchObject({ installed: false });
        expect(probed.length).toBeGreaterThan(0);
        for (const path of probed) expect(path).not.toContain(platform === 'win32' ? '/' : '\\');
        expect(fixtures.bootstrap.status(platform, probe(true))).toMatchObject({ installed: true });
      });

      it('builds the interactive command with model, UUID session id and identity env', () => {
        const { provider, requests } = harness(platform);
        const command = provider.buildInteractiveCommand(spec(platform));
        expectLaunch(platform, command);
        expectSequence(command.args, ['--model', fixtures.model.id]);
        expectSequence(command.args, ['--session-id', CONTRACT_SESSION_ID]);
        expect(command.args).not.toContain(PROMPT);
        expect(requests).toEqual([]);
        const auto = provider.buildInteractiveCommand(spec(platform, { model: 'auto' })).args;
        if (fixtures.model.autoArgs.length > 0) expectSequence(auto, fixtures.model.autoArgs);
        else expect(auto).not.toContain('--model');
      });

      it('starts headless sessions with the prompt, cwd, model and session id', () => {
        const { provider, requests } = harness(platform);
        const running = provider.startSession(spec(platform));
        expect(running.sessionId).toBe(CONTRACT_SESSION_ID);
        const [request] = requests;
        expectLaunch(platform, request);
        expect(request.cwd).toBe(CONTRACT_CWD[platform]);
        expectSequence(request.args, ['--model', fixtures.model.id]);
        expectSequence(request.args, ['--session-id', CONTRACT_SESSION_ID]);
        expect(request.args).toContain(PROMPT);
        expect(request.input).toBeUndefined();
      });

      it('sends text-only prompts over stdin and denies every tool', () => {
        const { provider, requests } = harness(platform);
        provider.startSession(spec(platform, { kind: 'meta', noTools: true }));
        expectLaunch(platform, requests[0]);
        expect(requests[0].args).not.toContain(PROMPT);
        expect(requests[0].input).toBe(PROMPT);
        expectSequence(requests[0].args, fixtures.noToolsArgs);
      });

      it('preserves native MCP policy, and keeps user MCP servers for dev sessions', () => {
        const native = harness(platform, 'native');
        native.provider.startSession(spec(platform, { kind: 'meta' }));
        const isolated = harness(platform, 'isolated');
        isolated.provider.startSession(spec(platform));
        for (const request of [native.requests[0], isolated.requests[0]]) {
          for (const arg of fixtures.mcpIsolationArgs) expect(request.args).not.toContain(arg);
        }
      });

      it('isolates headless meta MCP servers or refuses unverifiable isolation', () => {
        const { provider, requests } = harness(platform, 'isolated');
        const start = () => provider.startSession(spec(platform, { kind: 'meta' }));
        if (fixtures.isolatedHeadless === 'supported') {
          start();
          expectSequence(requests[0].args, fixtures.mcpIsolationArgs);
        } else {
          expect(start).toThrow(ValidationError);
          expect(requests).toEqual([]);
        }
      });

      it('handles a non-UUID session id consistently on every launch path', () => {
        const { provider, requests } = harness(platform);
        const invalid = spec(platform, { sessionId: 'not-a-uuid' });
        if (fixtures.invalidSessionId === 'rejected') {
          expect(() => provider.buildInteractiveCommand(invalid)).toThrow(ValidationError);
          expect(() => provider.startSession(invalid)).toThrow(ValidationError);
          expect(requests).toEqual([]);
        } else {
          expectSequence(provider.buildInteractiveCommand(invalid).args, ['--session-id', 'not-a-uuid']);
          provider.startSession(invalid);
          expectSequence(requests[0].args, ['--session-id', 'not-a-uuid']);
        }
      });

      it('builds warm workers with protocol, model, effort, tool and MCP args', () => {
        const { provider } = harness(platform);
        if (!fixtures.warm) {
          expect(provider.buildWarmCommand).toBeUndefined();
          return;
        }
        const warm = provider.buildWarmCommand!(spec(platform, { kind: 'meta', noTools: true }), [...CONTRACT_EFFORT_ARGS], CONTRACT_MCP_SERVERS);
        expectLaunch(platform, warm);
        expectSequence(warm.args, fixtures.warm.protocolArgs);
        expectSequence(warm.args, ['--model', fixtures.model.id]);
        expectSequence(warm.args, fixtures.warm.noToolsArgs);
        expect(warm.args.slice(-CONTRACT_EFFORT_ARGS.length)).toEqual(CONTRACT_EFFORT_ARGS);
        for (const arg of fixtures.mcpIsolationArgs) expect(warm.args).not.toContain(arg);
        expect(provider.buildWarmCommand!(spec(platform, { model: '' }), [], []).args).not.toContain('--model');
        const isolated = harness(platform, 'isolated').provider;
        const build = () => isolated.buildWarmCommand!(spec(platform, { kind: 'meta' }), [], CONTRACT_MCP_SERVERS);
        if (fixtures.warm.isolated === 'supported') expectSequence(build().args, fixtures.mcpIsolationArgs);
        else expect(build).toThrow(ValidationError);
      });
    });
  });
}
