import { NotFoundError, ValidationError } from '../kernel/error-types.js';
import { unwrapServerSpec } from './mcp-proxy-config.js';
import { healMcpConnection } from './mcp-connection-heal.js';
import type { McpProbeOutcome } from './mcp-connection-heal.js';
import type { ProviderRegistry } from '../provider/provider-registry.js';
import { isProviderExposed } from '../provider/default-provider-selection.js';
import type { McpSupport } from '../provider/provider-contract.js';
import type { MetaRunner } from '../meta/meta-runner.js';
import type { McpConfig } from './config.js';
import type {
  McpConfigDocument,
  McpConfigFileStore,
  McpToolEntry,
  McpToolDiscovery,
  McpToolInspection,
  McpToolInspector,
  McpToolToggleInput,
  McpApplyResult,
  McpServerEntry,
  McpServerInput,
  McpServerStatus,
  McpProviderInfo,
  ProviderMcpConfig,
} from './mcp-contract.js';

export interface McpServiceDeps {
  registry: ProviderRegistry;
  /** Used to discover a provider's config-file path via a headless session. */
  meta: MetaRunner;
  files: McpConfigFileStore;
  tools: McpToolInspector;
  config: McpConfig;
  /** Best-effort live reload hook for already-open interactive sessions. */
  liveReload?: (providerId: string, command: string) => number;
  /**
   * Best-effort AI diagnosis of a persistent connection failure, run after the
   * self-heal retries are exhausted. Returns a short cause/fix summary or null.
   */
  healDiagnose?: (
    serverName: string,
    message: string | null,
    output: string[],
  ) => Promise<string | null>;
  /**
   * Best-effort agentic remediation of a persistent connection failure, run
   * after the self-heal retries are exhausted and before {@link healDiagnose}.
   * It follows the fix the error itself prescribes and returns a short report
   * of what it did, or null when it could not act.
   */
  healRemediate?: (
    serverName: string,
    message: string | null,
    output: string[],
  ) => Promise<string | null>;
  /**
   * Whether the user is signed in with a Microsoft identity (Azure DevOps).
   * Microsoft-only providers (Agency) are hidden from {@link McpService.listProviders}
   * when false, so non-Microsoft users see no trace of Agency MCP management.
   * Defaults to always-exposed when omitted.
   */
  microsoftSignedIn?: () => boolean;
}

/**
 * Provider-agnostic management of MCP servers. It locates each provider's MCP
 * config file at runtime through a provider meta-session (never a hardcoded
 * path), reads the current `mcpServers` map, and upserts entries in place while
 * preserving all other file content.
 */
export interface McpService {
  /** Supported management categories; availability need not imply an installed CLI. */
  listProviders(): McpProviderInfo[];
  removeServer?(providerId: string, serverName: string): Promise<ProviderMcpConfig>;
  setServerEnabled?(providerId: string, serverName: string, enabled: boolean): Promise<ProviderMcpConfig>;
  configureBuiltin?(providerId: string, serverName: string, input: { arguments: string }): Promise<ProviderMcpConfig>;
  getServerOptions?(providerId: string, serverName: string): Promise<import('./mcp-contract.js').McpCommandOptions>;
  startAuthentication?(providerId: string, serverName: string): Promise<import('./mcp-contract.js').McpAuthenticationJob>;
  authenticationStatus?(providerId: string, serverName: string, jobId: string): Promise<import('./mcp-contract.js').McpAuthenticationJob>;
  cancelAuthentication?(providerId: string, serverName: string, jobId: string): Promise<import('./mcp-contract.js').McpAuthenticationJob>;
  /** Explicitly restarts running sessions so a saved global built-in change applies to them. */
  applyToRunningSessions?(providerId: string): Promise<{ restartedSessions: number; failedSessions: number }>;
  /**
   * Current MCP config (path + servers) for a provider. This is deliberately
   * cheap: it never spawns a live MCP server, so the surface loads instantly.
   * Each entry's tools are discovered on demand via {@link inspectServer}.
   */
  getServers(providerId: string): Promise<ProviderMcpConfig>;
  /**
   * Live tool discovery for a single server, run on demand. This spawns the
   * configured MCP server just long enough to list its tools, so it is only
   * invoked when the user actually opens a server's tools (never on list load).
   */
  inspectServer(providerId: string, serverName: string): Promise<McpServerEntry>;
  /**
   * Probe status for one server. Third-party categories report the last explicit
   * inspection. An explicit app-owned bridge check may run bounded protocol/host
   * verification and refresh only a recognized stale app registration.
   * A successful independent probe does not establish a running CLI connection.
   */
  serverStatus(providerId: string, serverName: string): Promise<McpServerStatus>;
  /** Adds or updates a single MCP server entry, returning the new config. */
  putServer(providerId: string, input: McpServerInput): Promise<ProviderMcpConfig>;
  /** Enables/disables one discovered MCP tool in provider config. */
  setToolEnabled(
    providerId: string,
    input: McpToolToggleInput,
  ): Promise<McpApplyResult>;
  /** Restarts/reloads one MCP server and open provider sessions where possible. */
  restartServer(providerId: string, serverName: string): Promise<McpApplyResult>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Rejects if a promise does not settle within `ms`, so a hung CLI can't block. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('MCP config discovery timed out')),
      ms,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error as Error);
      },
    );
  });
}

function configuredTools(spec: Record<string, unknown>): Set<string> | null {
  const tools = spec.tools;
  if (!Array.isArray(tools)) {
    return null;
  }
  const names = tools.filter((tool): tool is string => typeof tool === 'string');
  return names.includes('*') ? null : new Set(names);
}

/** An entry produced by a completed probe: tools and discovery are guaranteed. */
type ProbedEntry = McpServerEntry & {
  tools: McpToolEntry[];
  toolDiscovery: McpToolDiscovery & { authRequired: boolean; authUrl: string | null };
};

function toolEntries(
  spec: Record<string, unknown>,
  inspection: McpToolInspection,
): McpToolEntry[] {
  const allowList = configuredTools(spec);
  return inspection.tools
    .map((tool) => ({
      ...tool,
      enabled: allowList === null || allowList.has(tool.name),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function skippedInspection(message: string): McpToolInspection {
  return { status: 'skipped', message, output: [], tools: [] };
}

function isEnabledServer(spec: Record<string, unknown>): boolean {
  return spec.enabled !== false;
}

/** Surfaces object-valued `mcpServers` entries as a sorted server list. */
function serversFromDocument(
  document: McpConfigDocument | null,
): McpServerEntry[] {
  const map = document?.mcpServers;
  if (!isPlainObject(map)) {
    return [];
  }
  return Object.entries(map)
    .filter(([, spec]) => isPlainObject(spec))
    .map(([name, spec]) => ({
      name,
      // Present the user's real spec, never the proxy wrapper that fronts it on
      // disk; the launch proxy is an internal measurement detail.
      spec: unwrapServerSpec(spec as Record<string, unknown>),
      // Tools are discovered lazily (see McpService.inspectServer). Listing the
      // servers must never spawn a child process, so entries start "unprobed".
      toolDiscovery: {
        status: 'skipped' as const,
        message: 'Open this server to discover its tools.',
        output: [],
      },
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function createMcpService(deps: McpServiceDeps): McpService {
  // Config-file paths rarely move, so cache the discovered path per provider to
  // avoid re-running a full CLI meta-session on every request.
  const pathCache = new Map<string, string>();

  function ensureEnabled(): void {
    if (!deps.config.enabled) {
      throw new ValidationError('MCP server management is disabled');
    }
  }

  function requireSupport(providerId: string): McpSupport {
    // registry.get throws NotFoundError for unknown providers.
    const support = deps.registry.get(providerId).mcp;
    if (!support) {
      throw new NotFoundError(`Provider '${providerId}' does not support MCP`);
    }
    return support;
  }

  async function resolveConfigPath(
    providerId: string,
    support: McpSupport,
  ): Promise<string> {
    const cached = pathCache.get(providerId);
    if (cached) {
      return cached;
    }
    const defaultPath = support.defaultConfigPath();
    let resolved = defaultPath;
    // Fast path: when the documented config file already exists, read it
    // directly and skip the expensive provider meta-session entirely. The CLI
    // is only consulted when the default is absent (e.g. a non-standard
    // location), and even then it is bounded so a slow/hung CLI can't freeze
    // the surface.
    const existing = await deps.files.read(defaultPath);
    if (existing === null) {
      const discovered = await discoverConfigPath(providerId, support);
      if (discovered) {
        resolved = discovered;
      }
    }
    pathCache.set(providerId, resolved);
    return resolved;
  }

  async function discoverConfigPath(
    providerId: string,
    support: McpSupport,
  ): Promise<string | null> {
    try {
      const reply = await withTimeout(
        deps.meta.run({
          featureId: `mcp:${providerId}`,
          prompt: support.configPathPrompt,
          scope: 'internal',
          label: 'MCP config discovery',
        }),
        deps.config.discoveryTimeoutMs,
      );
      return support.parseConfigPath(reply);
    } catch {
      // A failed/timed-out meta-session must not block the surface; fall back
      // to the provider's documented default path.
      return null;
    }
  }

  async function probeTools(
    name: string,
    spec: Record<string, unknown>,
  ): Promise<McpToolInspection> {
    try {
      return await deps.tools.inspect({
        serverName: name,
        spec,
        timeoutMs: deps.config.discoveryTimeoutMs,
      });
    } catch (error) {
      return {
        status: 'failed',
        message: error instanceof Error ? error.message : String(error),
        output: [],
        tools: [],
      };
    }
  }

  /** Builds a fully-annotated entry from a completed inspection. */
  function entryFrom(
    name: string,
    spec: Record<string, unknown>,
    inspection: McpToolInspection,
  ): ProbedEntry {
    return {
      name,
      spec,
      tools: toolEntries(spec, inspection),
      toolDiscovery: {
        status: inspection.status,
        message: inspection.message,
        output: inspection.output,
        authRequired: inspection.authRequired ?? false,
        authUrl: inspection.authUrl ?? null,
      },
    };
  }

  /** Probes one already-resolved server spec, honoring the disabled flag. */
  async function inspectOne(
    name: string,
    spec: Record<string, unknown>,
  ): Promise<ProbedEntry> {
    const inspection = isEnabledServer(spec)
      ? await probeTools(name, spec)
      : skippedInspection('Server is disabled in provider config');
    return entryFrom(name, spec, inspection);
  }

  function toConfig(
    providerId: string,
    configPath: string,
    document: McpConfigDocument | null,
  ): ProviderMcpConfig {
    return {
      providerId,
      configPath,
      exists: document !== null,
      servers: serversFromDocument(document),
    };
  }

  async function readConfig(
    providerId: string,
    support: McpSupport,
  ): Promise<{ configPath: string; document: McpConfigDocument | null }> {
    const configPath = await resolveConfigPath(providerId, support);
    return { configPath, document: await deps.files.read(configPath) };
  }

  function serverSpec(
    document: McpConfigDocument | null,
    serverName: string,
  ): Record<string, unknown> {
    const servers = document?.mcpServers;
    const spec = isPlainObject(servers) ? servers[serverName] : undefined;
    if (!isPlainObject(spec)) {
      throw new NotFoundError(`Unknown MCP server: ${serverName}`);
    }
    // Callers (tool discovery, restart) operate on the user's real spec, not the
    // on-disk proxy wrapper.
    return unwrapServerSpec(spec);
  }

  function liveReload(providerId: string, support: McpSupport): {
    command: string | null;
    count: number;
  } {
    const command = support.liveReloadCommand ?? null;
    if (!command || !deps.liveReload) {
      return { command, count: 0 };
    }
    return { command, count: deps.liveReload(providerId, command) };
  }

  async function resultFor(
    providerId: string,
    support: McpSupport,
    configPath: string,
    document: McpConfigDocument,
    server: McpServerEntry,
  ): Promise<McpApplyResult> {
    const base = toConfig(providerId, configPath, document);
    const config: ProviderMcpConfig = {
      ...base,
      // Swap the freshly-probed entry into the otherwise-lazy list so the
      // caller sees this server's live tools without probing every sibling.
      servers: base.servers.map((entry) =>
        entry.name === server.name ? server : entry,
      ),
    };
    const reloaded = liveReload(providerId, support);
    return {
      config,
      server,
      liveReloadedSessions: reloaded.count,
      liveReloadCommand: reloaded.command,
    };
  }

  return {
    listProviders() {
      if (!deps.config.enabled) {
        return [];
      }
      const signedIn = deps.microsoftSignedIn?.() ?? true;
      return deps.registry
        .list()
        .filter((provider) => provider.mcp)
        .filter((provider) => isProviderExposed(provider.id, signedIn))
        .map((provider) => ({ id: provider.id }));
    },

    async getServers(providerId) {
      ensureEnabled();
      const support = requireSupport(providerId);
      const { configPath, document } = await readConfig(providerId, support);
      return toConfig(providerId, configPath, document);
    },

    async inspectServer(providerId, serverNameInput) {
      ensureEnabled();
      const support = requireSupport(providerId);
      const serverName = serverNameInput.trim();
      if (!serverName) {
        throw new ValidationError('MCP server name is required');
      }
      const { document } = await readConfig(providerId, support);
      const spec = serverSpec(document, serverName);
      return await inspectOne(serverName, spec);
    },

    async serverStatus(providerId, serverNameInput) {
      ensureEnabled();
      const support = requireSupport(providerId);
      const serverName = serverNameInput.trim();
      if (!serverName) {
        throw new ValidationError('MCP server name is required');
      }
      const { document } = await readConfig(providerId, support);
      const spec = serverSpec(document, serverName);
      if (!isEnabledServer(spec)) {
        return {
          name: serverName,
          status: 'disabled',
          toolCount: 0,
          authRequired: false,
          authUrl: null,
          message: 'Server is disabled in provider config',
        };
      }
      // Only stdio servers (a spawnable command) can be probed for a live
      // connection; URL-only entries are proxied by the provider CLI itself.
      if (typeof spec.command !== 'string' || spec.command.length === 0) {
        return {
          name: serverName,
          status: 'unsupported',
          toolCount: 0,
          authRequired: false,
          authUrl: null,
          message: 'Live status is only available for stdio MCP servers',
        };
      }
      const probe = async (): Promise<McpProbeOutcome> => {
        const entry = await inspectOne(serverName, spec);
        const discovery = entry.toolDiscovery;
        if (discovery.status === 'ok') {
          return { kind: 'connected', toolCount: entry.tools.length };
        }
        if (discovery.authRequired) {
          return {
            kind: 'auth-required',
            authUrl: discovery.authUrl,
            message: discovery.message,
          };
        }
        return {
          kind: 'error',
          message: discovery.message,
          output: discovery.output,
        };
      };
      const { outcome, attempts } = await healMcpConnection({
        probe,
        remediate: deps.healRemediate
          ? (message, output) => deps.healRemediate!(serverName, message, output)
          : undefined,
        diagnose: deps.healDiagnose
          ? (message, output) => deps.healDiagnose!(serverName, message, output)
          : undefined,
      });
      if (outcome.kind === 'connected') {
        return {
          name: serverName,
          status: 'connected',
          toolCount: outcome.toolCount,
          authRequired: false,
          authUrl: null,
          message: null,
        };
      }
      if (outcome.kind === 'auth-required') {
        return {
          name: serverName,
          status: 'auth-required',
          toolCount: 0,
          authRequired: true,
          authUrl: outcome.authUrl,
          message: outcome.message,
        };
      }
      return {
        name: serverName,
        status: 'error',
        toolCount: 0,
        authRequired: false,
        authUrl: null,
        message: outcome.message,
        healAttempts: attempts,
      };
    },

    async putServer(providerId, input) {
      ensureEnabled();
      const support = requireSupport(providerId);
      const name = input.name.trim();
      if (!name) {
        throw new ValidationError('MCP server name is required');
      }
      if (!isPlainObject(input.spec)) {
        throw new ValidationError('MCP server configuration must be an object');
      }
      const configPath = await resolveConfigPath(providerId, support);
      const current = (await deps.files.read(configPath)) ?? {};
      const existing = isPlainObject(current.mcpServers) ? current.mcpServers : {};
      const next: McpConfigDocument = {
        ...current,
        mcpServers: { ...existing, [name]: input.spec },
      };
      await deps.files.write(configPath, next);
      return toConfig(providerId, configPath, next);
    },

    async setToolEnabled(providerId, input) {
      ensureEnabled();
      const support = requireSupport(providerId);
      const serverName = input.serverName.trim();
      const toolName = input.toolName.trim();
      if (!serverName) {
        throw new ValidationError('MCP server name is required');
      }
      if (!toolName) {
        throw new ValidationError('MCP tool name is required');
      }
      const { configPath, document } = await readConfig(providerId, support);
      const spec = serverSpec(document, serverName);
      const current = document!;
      const inspection = await probeTools(serverName, spec);
      if (inspection.status !== 'ok') {
        throw new ValidationError(
          inspection.message ?? 'MCP tool discovery failed',
        );
      }
      const discovered = inspection.tools.map((tool) => tool.name).sort();
      if (!discovered.includes(toolName)) {
        throw new NotFoundError(`Unknown MCP tool: ${toolName}`);
      }
      const enabled = new Set(
        toolEntries(spec, inspection)
          .filter((tool) => tool.enabled)
          .map((tool) => tool.name),
      );
      if (input.enabled) {
        enabled.add(toolName);
      } else {
        enabled.delete(toolName);
      }
      const nextTools =
        enabled.size === discovered.length
          ? ['*']
          : discovered.filter((tool) => enabled.has(tool));
      const nextSpec = { ...spec, tools: nextTools };
      const existing = current.mcpServers as Record<string, unknown>;
      const next: McpConfigDocument = {
        ...current,
        mcpServers: { ...existing, [serverName]: nextSpec },
      };
      await deps.files.write(configPath, next);
      // Reuse the inspection we already ran; the enabled flags follow nextSpec.
      const server = entryFrom(serverName, nextSpec, inspection);
      return await resultFor(providerId, support, configPath, next, server);
    },

    async restartServer(providerId, serverNameInput) {
      ensureEnabled();
      const support = requireSupport(providerId);
      const serverName = serverNameInput.trim();
      if (!serverName) {
        throw new ValidationError('MCP server name is required');
      }
      const { configPath, document } = await readConfig(providerId, support);
      const spec = serverSpec(document, serverName);
      const current = document!;
      const server = await inspectOne(serverName, spec);
      return await resultFor(providerId, support, configPath, current, server);
    },
  };
}
