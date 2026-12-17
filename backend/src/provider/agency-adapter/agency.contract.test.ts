import { fileURLToPath } from 'node:url';
import { createAgencyBootstrapper } from '../../agency-bootstrap/agency-bootstrapper.js';
import { createAgencyDetector } from '../../agency-bootstrap/agency-detector.js';
import { agencyInstallPaths } from '../../agency-bootstrap/agency-install-paths.js';
import { parseAgencyVersion } from '../../agency-bootstrap/agency-version.js';
import { parseAvailableModels } from '../../meta/model-catalog/model-catalog-parser.js';
import type { ProcessSpawner, SpawnRequest } from '../process-kernel/process-spawner.js';
import { readCliUsageFixture } from '../cli-store/cli-usage-fixture.js';
import type { CliSessionStore } from '../cli-store/cli-session-store.js';
import { CONTRACT_FEATURE_ID, CONTRACT_SESSION_ID, describeProviderContract } from '../provider-contract-suite.js';
import { agencyDefaults } from './config.js';
import { createAgencyProvider } from './agency-provider.js';
import { resolveAgencyNativeCopilot } from './agency-env-mapper.js';

/** Where the native Copilot CLI that Agency forwards to lives in the Windows fixture PATH. */
const NATIVE_COPILOT = 'C:\\tools\\copilot.exe';

function parseCatalog(text: string) {
  try {
    return parseAvailableModels(JSON.parse(text) as Record<string, unknown>).map(({ id, name }) => ({ id, label: name }));
  } catch {
    return [];
  }
}

async function installCommand(platform: NodeJS.Platform) {
  const requests: SpawnRequest[] = [];
  const spawner: ProcessSpawner = {
    spawn(request) {
      requests.push(request);
      return { onStdoutLine() {}, onStderrLine() {}, onExit() {}, kill() {}, done: Promise.resolve(0), snapshot: () => ({ phase: 'exited' }) };
    },
  };
  await createAgencyBootstrapper({ platform, detect: () => false, spawner, env: {} }).install(() => {});
  return { command: requests[0].command, args: requests[0].args };
}

describeProviderContract('Agency', (deps) => createAgencyProvider(agencyDefaults, {
  spawner: deps.spawner,
  baseEnv: deps.baseEnv,
  importStore: { listImportable: () => [] } as unknown as CliSessionStore,
  mcpPolicy: deps.mcpPolicy,
  nativeCopilot: () => resolveAgencyNativeCopilot(deps.baseEnv.PATH, {
    isWindows: deps.platform === 'win32',
    fileExists: (path) => path === NATIVE_COPILOT,
  }),
}), {
  dir: fileURLToPath(new URL('../__fixtures__/agency/', import.meta.url)),
  id: 'agency',
  capabilities: { warmTransport: 'acp', planUsage: 'aic-panel' },
  executable: agencyDefaults.executable,
  argPrefix: [agencyDefaults.subcommand, '--'],
  secretEnvKeys: ['GH_TOKEN'],
  model: { id: 'claude-sonnet-4.5', autoArgs: ['--model', 'auto'], defaultId: agencyDefaults.defaultModel },
  noToolsArgs: ['--available-tools'],
  mcpIsolationArgs: ['--disable-builtin-mcps', '--disable-mcp-server'],
  isolatedHeadless: 'rejected',
  invalidSessionId: 'passthrough',
  warm: { protocolArgs: ['--acp'], noToolsArgs: ['--available-tools'], isolated: 'rejected' },
  pathPrefix: (platform) => platform === 'win32' ? 'C:\\tools' : null,
  usage: {
    file: 'usage.jsonl',
    expectedFile: 'usage.expected.json',
    read: (text) => readCliUsageFixture(text, CONTRACT_SESSION_ID, {
      featureId: CONTRACT_FEATURE_ID, provider: 'agency', requestedModel: 'claude-sonnet-4.5',
    }),
  },
  failuresFile: 'failures.json',
  modelCatalog: {
    file: 'models.json',
    parse: parseCatalog,
    expectedIds: ['auto', 'claude-sonnet-4.5', 'gemini-2.5-pro'],
  },
  bootstrap: {
    versionFile: 'version.txt',
    parseVersion: parseAgencyVersion,
    expectedVersion: '2026.12.8.1',
    status: (platform, probe) => createAgencyBootstrapper({
      platform,
      spawner: { spawn: () => { throw new Error('status must not spawn'); } },
      env: {},
      detect: createAgencyDetector({
        paths: () => agencyInstallPaths(platform, {}, probe.home),
        pathExists: probe.exists,
      }),
    }).status(),
    installCommand,
  },
});
