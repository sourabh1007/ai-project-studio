import type { McpServerEntry } from './types.js';

/**
 * Sign-in status shown on an MCP server card, derived from the last explicit
 * check. `connected` (green), `failed` (red) and `manual` (cannot be checked
 * from the IDE) are the decisive states; `unchecked`/`stale` invite a check.
 * Colour is never the only signal: every state has its own label and glyph.
 */
export type McpAuthTone = 'connected' | 'failed' | 'manual' | 'unchecked' | 'stale' | 'checking';

export interface McpAuthView {
  tone: McpAuthTone;
  /** Short visible status text. */
  label: string;
  /** One-sentence explanation or next step (tooltip and dialog copy). */
  detail: string;
  /** Whether the key action can run a check or sign-in for this server. */
  actionable: boolean;
}

/** A successful check older than this is shown as "last connected", not green. */
export const MCP_AUTH_STALE_MS = 24 * 60 * 60 * 1000;

/** Compact relative age, e.g. "just now", "5 min ago", "3 h ago", "2 d ago". */
export function formatCheckAge(checkedAt: string | null | undefined, now: number): string {
  const at = checkedAt ? Date.parse(checkedAt) : Number.NaN;
  if (!Number.isFinite(at)) return 'never';
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

export interface McpAuthViewInput {
  server: McpServerEntry;
  /** Whether the IDE can start this server to check it (tools capability). */
  checkable: boolean;
  /** Reason shown when it cannot be checked from the IDE. */
  uncheckableReason?: string | null;
  checking?: boolean;
  /** Tools listed by the latest successful check, when known. */
  toolCount?: number;
  now: number;
}

/**
 * Native built-ins report `authState` from the backend; custom servers only
 * report tool discovery. Derive the sign-in state (and record when it was
 * observed) so every card shows green/red after an explicit check.
 */
export function withObservedAuthState(entry: McpServerEntry, now: number): McpServerEntry {
  const discovery = entry.toolDiscovery;
  if (entry.authState || !discovery || discovery.status === 'skipped') return entry;
  const checkedAt = new Date(now).toISOString();
  if (discovery.authRequired) {
    return { ...entry, authState: { state: 'required', checkedAt, message: discovery.message ?? 'The server asked you to sign in.' } };
  }
  return discovery.status === 'ok'
    ? { ...entry, authState: { state: 'ready', checkedAt, message: 'Listed tools.' } }
    : { ...entry, authState: { state: 'unknown', checkedAt, message: discovery.message ?? 'The check did not finish.' } };
}

export function mcpAuthView({ server, checkable, uncheckableReason, checking, toolCount, now }: McpAuthViewInput): McpAuthView {
  const name = server.displayName ?? server.name;
  if (checking) {
    return { tone: 'checking', label: 'Checking sign-in…', detail: `Starting ${name}. A sign-in window may appear.`, actionable: false };
  }
  if (server.catalog) {
    return { tone: 'manual', label: 'Not configured', detail: 'Configure this server before checking its sign-in.', actionable: false };
  }
  if (server.enabled === false) {
    return { tone: 'manual', label: 'Disabled', detail: 'Enable this server to check its sign-in.', actionable: false };
  }
  if (!checkable) {
    return {
      tone: 'manual', label: 'Manual sign-in',
      detail: uncheckableReason ?? 'The IDE cannot check this server. Sign in with its own CLI.',
      actionable: false,
    };
  }
  const auth = server.authState;
  if (auth?.interrupted) {
    const command = server.commandPreview ? ` Run ${server.commandPreview} in a terminal,` : ' Run the server from its CLI,';
    return {
      tone: 'manual', label: 'Finish sign-in in a terminal',
      detail: `A sign-in prompt was still open when the check ended.${command} complete sign-in, then check again.`,
      actionable: true,
    };
  }
  const age = formatCheckAge(auth?.checkedAt, now);
  switch (auth?.state) {
    case 'ready': {
      const checkedAt = Date.parse(auth.checkedAt ?? '');
      if (!Number.isFinite(checkedAt) || now - checkedAt > MCP_AUTH_STALE_MS) {
        return { tone: 'stale', label: `Last connected ${age}`, detail: 'Check again to confirm the sign-in still works.', actionable: true };
      }
      const tools = toolCount === undefined ? '' : ` · ${toolCount} tool${toolCount === 1 ? '' : 's'}`;
      return {
        tone: 'connected', label: `Connected${tools}`,
        detail: `Signed in and listed tools ${age}. Some tools may still require additional permissions.`,
        actionable: true,
      };
    }
    case 'rejected':
      return { tone: 'failed', label: 'Sign-in rejected', detail: auth.message, actionable: true };
    case 'expired':
      return { tone: 'failed', label: 'Sign-in expired', detail: auth.message, actionable: true };
    case 'required':
      return { tone: 'failed', label: 'Sign-in required', detail: auth.message, actionable: true };
    default:
      return auth?.checkedAt
        ? { tone: 'unchecked', label: 'Check inconclusive', detail: auth.message, actionable: true }
        : { tone: 'unchecked', label: 'Not checked', detail: 'Check whether this server accepts your sign-in.', actionable: true };
  }
}
