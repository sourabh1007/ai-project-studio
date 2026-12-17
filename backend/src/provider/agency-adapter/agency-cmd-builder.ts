import type { HeadlessMcpPolicy, SessionSpec } from '../provider-contract.js';
import {
  buildCopilotArgs,
  type Command,
} from '../copilot-adapter/copilot-cmd-builder.js';
import type { AgencyConfig } from './config.js';

/**
 * Builds the command to run a session through the Agency CLI. Agency wraps the
 * same underlying Copilot CLI via `agency copilot -- <passthrough>`, so the
 * passthrough flags are produced by the shared {@link buildCopilotArgs}.
 */
export function buildAgencyCommand(
  spec: SessionSpec,
  config: AgencyConfig,
  disabledMcpServers: readonly string[] = [],
  mcpPolicy: HeadlessMcpPolicy = 'native',
): Command {
  return {
    command: config.executable,
    args: [
      config.subcommand,
      ...agencyMcpFreeArgs(spec),
      '--',
      ...buildCopilotArgs(spec, config, disabledMcpServers, mcpPolicy),
    ],
  };
}

/** Agency's own switches that keep its default MCPs and config plugins out of a tool-free session. */
export function agencyMcpFreeArgs(spec: SessionSpec): string[] {
  return spec.mcpFree ? ['--no-default-mcps', '--no-config-plugins'] : [];
}
