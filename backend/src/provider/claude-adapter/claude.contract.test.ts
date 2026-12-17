import { fileURLToPath } from 'node:url';
import { resolveExecutable } from '../../terminal/executable-resolver.js';
import { describeProviderContract } from '../provider-contract-suite.js';
import { buildClaudeInstallCommand } from './claude-commands.js';
import { parseClaudeUsage } from './claude-protocol.js';
import { claudeVersionCapabilities, createClaudeProvider } from './claude-provider.js';
import { claudeConfigSchema, claudeDefaults } from './config.js';

function parseCatalog(text: string) {
  try {
    const parsed = claudeConfigSchema.shape.models.safeParse((JSON.parse(text) as { models?: unknown }).models);
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

describeProviderContract('Claude', (deps) => createClaudeProvider(claudeDefaults, {
  spawner: deps.spawner,
  baseEnv: deps.baseEnv,
  logger: deps.logger,
  mcpPolicy: deps.mcpPolicy,
}), {
  dir: fileURLToPath(new URL('../__fixtures__/claude/', import.meta.url)),
  id: 'claude',
  capabilities: { interactiveBootstrap: 'command' },
  executable: claudeDefaults.executable,
  argPrefix: [],
  secretEnvKeys: ['ANTHROPIC_API_KEY'],
  model: { id: 'sonnet', autoArgs: [], defaultId: claudeDefaults.defaultModel },
  noToolsArgs: ['--tools', '', '--disallowedTools', 'mcp__*'],
  mcpIsolationArgs: ['--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'],
  isolatedHeadless: 'supported',
  invalidSessionId: 'rejected',
  warm: null,
  pathPrefix: () => null,
  usage: {
    file: 'usage.jsonl',
    expectedFile: 'usage.expected.json',
    read: (text) => text.split(/\r?\n/).flatMap((line) => parseClaudeUsage(line) ?? []),
  },
  failuresFile: 'failures.json',
  modelCatalog: {
    file: 'models.json',
    parse: parseCatalog,
    expectedIds: ['default', 'sonnet', 'opus', 'haiku'],
  },
  bootstrap: {
    versionFile: 'version.txt',
    parseVersion: (output) => claudeVersionCapabilities(output).version,
    expectedVersion: '2.1.30',
    status: (platform, probe) => {
      const resolved = resolveExecutable(claudeDefaults.executable, {
        isWindows: platform === 'win32', pathEnv: probe.pathEnv, pathExt: '.EXE;.CMD', fileExists: probe.exists,
      });
      return { installed: probe.exists(resolved) };
    },
    installCommand: async (platform) => buildClaudeInstallCommand(claudeDefaults, platform),
  },
});
