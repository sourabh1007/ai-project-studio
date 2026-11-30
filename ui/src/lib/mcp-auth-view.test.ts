import { describe, expect, it } from 'vitest';
import { formatCheckAge, mcpAuthView, MCP_AUTH_STALE_MS, withObservedAuthState } from './mcp-auth-view.js';
import type { McpServerEntry } from './types.js';

const now = Date.parse('2026-11-27T12:00:00Z');
const at = (msAgo: number) => new Date(now - msAgo).toISOString();
const server = (overrides: Partial<McpServerEntry> = {}): McpServerEntry => ({
  name: 'global-builtins:bluebird', displayName: 'bluebird', spec: { enabled: true }, enabled: true, ...overrides,
});
const view = (overrides: Partial<McpServerEntry> = {}, extra: Partial<Parameters<typeof mcpAuthView>[0]> = {}) =>
  mcpAuthView({ server: server(overrides), checkable: true, now, ...extra });

describe('formatCheckAge', () => {
  it.each([
    [null, 'never'], ['not a date', 'never'], [at(10_000), 'just now'], [at(5 * 60_000), '5 min ago'],
    [at(3 * 3_600_000), '3 h ago'], [at(50 * 3_600_000), '2 d ago'], [new Date(now + 60_000).toISOString(), 'just now'],
  ])('formats %s as %s', (checkedAt, expected) => {
    expect(formatCheckAge(checkedAt, now)).toBe(expected);
  });
});

describe('mcpAuthView', () => {
  it('shows green only for a recent successful check, with the tool count when known', () => {
    expect(view({ authState: { state: 'ready', checkedAt: at(120_000), message: '' } }, { toolCount: 6 }))
      .toEqual({ tone: 'connected', label: 'Connected · 6 tools', actionable: true,
        detail: 'Signed in and listed tools 2 min ago. Some tools may still require additional permissions.' });
    expect(view({ authState: { state: 'ready', checkedAt: at(0), message: '' } }, { toolCount: 1 }).label).toBe('Connected · 1 tool');
    expect(view({ authState: { state: 'ready', checkedAt: at(0), message: '' } }).label).toBe('Connected');
  });

  it('downgrades an old or undated success to a stale prompt to re-check', () => {
    expect(view({ authState: { state: 'ready', checkedAt: at(MCP_AUTH_STALE_MS + 1), message: '' } }))
      .toMatchObject({ tone: 'stale', label: 'Last connected 1 d ago', actionable: true });
    expect(view({ authState: { state: 'ready', checkedAt: null, message: '' } })).toMatchObject({ tone: 'stale', label: 'Last connected never' });
  });

  it.each([
    ['rejected', 'Sign-in rejected'], ['expired', 'Sign-in expired'], ['required', 'Sign-in required'],
  ] as const)('shows red for %s with the observed reason', (state, label) => {
    expect(view({ authState: { state, checkedAt: at(0), message: 'Observed reason.' } }))
      .toEqual({ tone: 'failed', label, detail: 'Observed reason.', actionable: true });
  });

  it('distinguishes never-checked from an inconclusive check', () => {
    expect(view()).toMatchObject({ tone: 'unchecked', label: 'Not checked', actionable: true });
    expect(view({ authState: { state: 'unknown', checkedAt: null, message: 'Not checked.' } })).toMatchObject({ label: 'Not checked' });
    expect(view({ authState: { state: 'unknown', checkedAt: at(0), message: 'Timed out.' } }))
      .toEqual({ tone: 'unchecked', label: 'Check inconclusive', detail: 'Timed out.', actionable: true });
  });

  it('marks servers the IDE cannot check as manual and not actionable', () => {
    expect(view({ catalog: true })).toMatchObject({ tone: 'manual', label: 'Not configured', actionable: false });
    expect(view({ enabled: false })).toMatchObject({ tone: 'manual', label: 'Disabled', actionable: false });
    expect(mcpAuthView({ server: server(), checkable: false, uncheckableReason: 'Not installed.', now }))
      .toEqual({ tone: 'manual', label: 'Manual sign-in', detail: 'Not installed.', actionable: false });
    expect(mcpAuthView({ server: server(), checkable: false, now }).detail).toContain('Sign in with its own CLI');
  });

  it('asks to finish an interrupted native sign-in in a terminal, naming the command when known', () => {
    const interrupted = { state: 'unknown' as const, checkedAt: at(0), message: '', interrupted: true };
    expect(view({ authState: interrupted, commandPreview: 'agency mcp bluebird' }))
      .toMatchObject({ tone: 'manual', label: 'Finish sign-in in a terminal', actionable: true });
    expect(view({ authState: interrupted, commandPreview: 'agency mcp bluebird' }).detail).toContain('Run agency mcp bluebird in a terminal');
    expect(view({ authState: interrupted }).detail).toContain('Run the server from its CLI');
  });

  it('reports a running check without allowing another', () => {
    expect(view({}, { checking: true })).toEqual({
      tone: 'checking', label: 'Checking sign-in…', detail: 'Starting bluebird. A sign-in window may appear.', actionable: false,
    });
    expect(mcpAuthView({ server: { name: 'raw', spec: {} }, checkable: true, checking: true, now }).detail).toContain('Starting raw');
  });
});

describe('withObservedAuthState', () => {
  const discovered = (toolDiscovery: McpServerEntry['toolDiscovery'], authState?: McpServerEntry['authState']) =>
    withObservedAuthState(server({ toolDiscovery, authState }), now).authState;

  it('derives green, red and inconclusive states from a custom server check, stamped with the observation time', () => {
    expect(discovered({ status: 'ok', message: null, output: [] }))
      .toEqual({ state: 'ready', checkedAt: at(0), message: 'Listed tools.' });
    expect(discovered({ status: 'failed', message: 'HTTP 401', output: [], authRequired: true }))
      .toEqual({ state: 'required', checkedAt: at(0), message: 'HTTP 401' });
    expect(discovered({ status: 'failed', message: null, output: [], authRequired: true })?.message).toBe('The server asked you to sign in.');
    expect(discovered({ status: 'failed', message: 'Timed out', output: [] })).toMatchObject({ state: 'unknown', message: 'Timed out' });
    expect(discovered({ status: 'failed', message: null, output: [] })?.message).toBe('The check did not finish.');
  });

  it('keeps native observations and never-run discovery unchanged', () => {
    const native = { state: 'rejected' as const, checkedAt: at(5), message: 'Rejected' };
    expect(discovered({ status: 'ok', message: null, output: [] }, native)).toBe(native);
    expect(discovered({ status: 'skipped', message: null, output: [] })).toBeUndefined();
    expect(discovered(undefined)).toBeUndefined();
  });
});
