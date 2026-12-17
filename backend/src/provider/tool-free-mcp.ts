import type { IAIProvider, SessionSpec } from './provider-contract.js';

/**
 * Tool-free metasessions (the whole warm pool, and cold `noTools` turns) load
 * no MCP servers. They cannot call MCP tools, but a CLI that loads its MCP
 * config per ACP session started every configured server again on each warm
 * turn without stopping the previous copies: one leaked process per server
 * per turn, and a browser sign-in page for every Microsoft-authenticated
 * server. Sessions that use tools keep their normal MCP configuration.
 */
export function withToolFreeMcpSuppression(
  provider: IAIProvider,
  serverNames: () => readonly string[],
): IAIProvider {
  const suppress = (spec: SessionSpec): SessionSpec => spec.kind === 'meta' && spec.noTools
    ? { ...spec, mcpFree: true,
      suppressMcpServers: [...new Set([...(spec.suppressMcpServers ?? []), ...serverNames()])] }
    : spec;
  return {
    ...provider,
    startSession: (spec) => provider.startSession(suppress(spec)),
    ...(provider.buildWarmCommand ? {
      buildWarmCommand: (spec, extraArgs, disabled) => provider.buildWarmCommand!(suppress(spec), extraArgs, disabled),
    } : {}),
  };
}

/** The CLI-native server name of an MCP inventory entry (`copilot-user:foo` → `foo`). */
export function nativeMcpServerName(entryName: string): string {
  return entryName.slice(entryName.lastIndexOf(':') + 1);
}
