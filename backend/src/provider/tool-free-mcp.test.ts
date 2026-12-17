import { describe, expect, it, vi } from 'vitest';
import { nativeMcpServerName, withToolFreeMcpSuppression } from './tool-free-mcp.js';
import type { IAIProvider, SessionSpec } from './provider-contract.js';
import { buildCopilotArgs, buildCopilotWarmArgs } from './copilot-adapter/copilot-cmd-builder.js';
import { copilotDefaults } from './copilot-adapter/config.js';
import { agencyMcpFreeArgs, buildAgencyCommand } from './agency-adapter/agency-cmd-builder.js';
import { agencyDefaults } from './agency-adapter/config.js';

const spec = (over: Partial<SessionSpec> = {}): SessionSpec => ({
  sessionId: '3f2b8c1e-9a4d-4e6f-8b1a-2c3d4e5f6a7b', featureId: 'f', prompt: 'p', model: 'auto', kind: 'meta', noTools: true,
  otelFilePath: 'usage.jsonl', ...over,
} as SessionSpec);
const disabled = (args: string[]) => args.flatMap((arg, i) => arg === '--disable-mcp-server' ? [args[i + 1]] : []);

describe('tool-free metasessions load no MCP servers', () => {
  it('marks only tool-free meta sessions MCP-free, merging names without duplicates', () => {
    const startSession = vi.fn();
    const buildWarmCommand = vi.fn(() => ({ command: 'c', args: [], env: {} }));
    const names = vi.fn(() => ['ai-project-studio', 'ado']);
    const provider = withToolFreeMcpSuppression({ id: 'x', startSession, buildWarmCommand } as unknown as IAIProvider, names);
    provider.startSession(spec({ suppressMcpServers: ['ado', 'extra'] }));
    expect(startSession.mock.calls[0][0]).toMatchObject({ mcpFree: true, suppressMcpServers: ['ado', 'extra', 'ai-project-studio'] });
    provider.startSession(spec({ noTools: false }));
    provider.startSession(spec({ kind: 'dev' }));
    expect(startSession.mock.calls[1][0].mcpFree).toBeUndefined();
    expect(startSession.mock.calls[2][0].mcpFree).toBeUndefined();
    provider.buildWarmCommand!(spec(), ['--x'], ['corp']);
    expect(buildWarmCommand).toHaveBeenCalledWith(expect.objectContaining({ mcpFree: true }), ['--x'], ['corp']);
    expect(withToolFreeMcpSuppression({ id: 'y', startSession } as unknown as IAIProvider, names).buildWarmCommand).toBeUndefined();
  });

  it('maps inventory entries to native server names', () => {
    expect(nativeMcpServerName('global-builtins:ado')).toBe('ado');
    expect(nativeMcpServerName('copilot-user:ai-project-studio')).toBe('ai-project-studio');
    expect(nativeMcpServerName('plain')).toBe('plain');
  });

  it('disables built-ins and every named server for Copilot under any policy, once', () => {
    const free = spec({ mcpFree: true, suppressMcpServers: ['ai-project-studio', 'ado', 'ado'] });
    const native = buildCopilotWarmArgs(free, copilotDefaults, [], [], 'native');
    expect(native).toContain('--disable-builtin-mcps');
    expect(disabled(native)).toEqual(['ai-project-studio', 'ado']);
    const isolated = buildCopilotWarmArgs(free, copilotDefaults, [], ['ado', 'corp'], 'isolated');
    expect(isolated.filter((arg) => arg === '--disable-builtin-mcps')).toHaveLength(1);
    expect(disabled(isolated)).toEqual(['ado', 'corp', 'ai-project-studio']);
    expect(disabled(buildCopilotArgs(free, copilotDefaults, [], 'native'))).toEqual(['ai-project-studio', 'ado']);
    expect(buildCopilotArgs({ ...free, kind: 'dev' }, copilotDefaults, [], 'native')).not.toContain('--disable-builtin-mcps');
    expect(buildCopilotWarmArgs(spec(), copilotDefaults, [], [], 'native')).not.toContain('--disable-builtin-mcps');
    expect(buildCopilotWarmArgs(spec({ mcpFree: true }), copilotDefaults, [], [], 'native')).toContain('--disable-builtin-mcps');
  });

  it("adds Agency's own no-default-MCP and no-plugin switches before the passthrough", () => {
    expect(agencyMcpFreeArgs(spec())).toEqual([]);
    const { args } = buildAgencyCommand(spec({ mcpFree: true, suppressMcpServers: ['ado'] }), agencyDefaults, [], 'native');
    expect(args.slice(0, 4)).toEqual([agencyDefaults.subcommand, '--no-default-mcps', '--no-config-plugins', '--']);
    expect(disabled(args)).toEqual(['ado']);
  });
});
