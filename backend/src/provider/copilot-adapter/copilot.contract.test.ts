import { fileURLToPath } from 'node:url';
import { resolveExecutable } from '../../terminal/executable-resolver.js';
import { createCopilotBootstrapper } from '../../copilot-bootstrap/copilot-bootstrapper.js';
import { createCopilotDetector } from '../../copilot-bootstrap/copilot-detector.js';
import { parseAgencyVersion } from '../../agency-bootstrap/agency-version.js';
import { parseAvailableModels } from '../../meta/model-catalog/model-catalog-parser.js';
import type { ProcessSpawner, SpawnRequest } from '../process-kernel/process-spawner.js';
import { readCliUsageFixture } from '../cli-store/cli-usage-fixture.js';
import { CONTRACT_FEATURE_ID, CONTRACT_SESSION_ID, describeProviderContract } from '../provider-contract-suite.js';
import { copilotDefaults } from './config.js';
import { createCopilotProvider } from './copilot-provider.js';
import { resolveCopilotNativeCommand } from './copilot-native-command.js';

const executable = 'copilot-contract-cli';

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
  await createCopilotBootstrapper({ platform, detect: () => false, spawner, env: {} }).install(() => {});
  return { command: requests[0].command, args: requests[0].args };
}

describeProviderContract('Copilot', (deps) => createCopilotProvider({ ...copilotDefaults, executable }, {
  spawner: deps.spawner,
  baseEnv: deps.baseEnv,
  mcpPolicy: deps.mcpPolicy,
  mcpServerNames: () => deps.mcpServers,
  resolveCommand: resolveCopilotNativeCommand,
}), {
  dir: fileURLToPath(new URL('../__fixtures__/copilot/', import.meta.url)),
  id: 'copilot',
  capabilities: { warmTransport: 'acp', planUsage: 'aic-panel' },
  executable,
  argPrefix: [],
  secretEnvKeys: ['GH_TOKEN', 'COPILOT_GITHUB_TOKEN'],
  model: { id: 'gpt-5.4', autoArgs: ['--model', 'auto'], defaultId: copilotDefaults.defaultModel },
  noToolsArgs: ['--available-tools'],
  mcpIsolationArgs: ['--disable-builtin-mcps', '--disable-mcp-server', 'corp-search', '--disable-mcp-server', 'plugin:tracker'],
  isolatedHeadless: 'supported',
  invalidSessionId: 'passthrough',
  warm: { protocolArgs: ['--acp'], noToolsArgs: ['--available-tools'], isolated: 'supported' },
  pathPrefix: () => null,
  usage: {
    file: 'usage.jsonl',
    expectedFile: 'usage.expected.json',
    read: (text) => readCliUsageFixture(text, CONTRACT_SESSION_ID, {
      featureId: CONTRACT_FEATURE_ID, provider: 'copilot', requestedModel: 'auto',
    }),
  },
  failuresFile: 'failures.json',
  modelCatalog: {
    file: 'models.json',
    parse: parseCatalog,
    expectedIds: ['auto', 'gpt-5.4', 'gpt-5.4-mini', 'claude-opus-4.7'],
  },
  bootstrap: {
    versionFile: 'version.txt',
    parseVersion: parseAgencyVersion,
    expectedVersion: '0.0.369',
    status: (platform, probe) => createCopilotBootstrapper({
      platform,
      spawner: { spawn: () => { throw new Error('status must not spawn'); } },
      env: {},
      detect: createCopilotDetector({
        executable: copilotDefaults.executable,
        resolve: (command) => {
          const resolved = resolveExecutable(command, {
            isWindows: platform === 'win32', pathEnv: probe.pathEnv, pathExt: '.EXE;.CMD', fileExists: probe.exists,
          });
          return probe.exists(resolved) ? resolved : null;
        },
      }),
    }).status(),
    installCommand,
  },
});
