import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { McpAuthenticationJob, McpServerEntry } from '../../lib/types.js';
import { McpToolsView } from './mcp-tools-view.js';

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

const server = (values: Partial<McpServerEntry> = {}): McpServerEntry => ({ name: 'files', spec: {}, ...values });
const future = () => new Date(Date.now() + 60_000).toISOString();
const job = (values: Partial<McpAuthenticationJob> = {}): McpAuthenticationJob => ({
  id: 'job', serverName: 'files', status: 'pending', message: 'Waiting for browser', authUrl: 'https://login.example/x',
  deviceCode: 'ABCD', expiresAt: future(), ...values,
});

function mount(api: Partial<ApiClient>, props: Partial<Parameters<typeof McpToolsView>[0]> = {}) {
  const onOpenAuth = vi.fn();
  const onBackgroundError = vi.fn();
  const view = render(<ApiProvider value={api as ApiClient}>
    <McpToolsView providerId="agency" serverName="files" onOpenAuth={onOpenAuth} onBackgroundError={onBackgroundError} {...props} />
  </ApiProvider>);
  return { ...view, onOpenAuth, onBackgroundError };
}

describe('MCP tools view', () => {
  it('lists tools, configuration sources and output and reports unexpected failures', async () => {
    const inspectMcpServer = vi.fn()
      .mockResolvedValueOnce(server({
        tools: [{ name: 'read', description: 'Read files', enabled: true }],
        toolDiscovery: { status: 'ok', message: 'Listed', output: ['line 1'] },
        configurationConflict: true,
        configurationSources: [{ kind: 'global', source: 'agency.json', scope: 'Global', spec: { a: 1 } }],
      }))
      .mockRejectedValueOnce('socket closed')
      .mockResolvedValueOnce(server({ tools: [], toolDiscovery: { status: 'skipped', message: null, output: [] } }));
    const onObserved = vi.fn();
    mount({ inspectMcpServer } as Partial<ApiClient>, { onObserved, initialServer: server({ commandPreview: 'agency mcp files' }) });
    expect(screen.getByText('agency mcp files')).toBeInTheDocument();
    expect(await screen.findByText('1 tool')).toBeInTheDocument();
    expect(screen.getByText('Read files')).toBeInTheDocument();
    expect(screen.getByText(/Global and resolved settings differ/)).toBeInTheDocument();
    expect(screen.getByText('Global: agency.json')).toBeInTheDocument();
    expect(screen.getByText('line 1')).toBeInTheDocument();
    expect(onObserved).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh tools' }));
    expect(await screen.findByText('socket closed')).toBeInTheDocument();
    expect(screen.getByText('Check failed. Retry when ready.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry discovery' }));
    expect(await screen.findByText('No verified tool inventory is available.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Check unavailable');
  });

  it.each([
    ['rejected', 'Sign-in rejected'],
    ['expired', 'Sign-in expired'],
  ] as const)('labels %s sign-in and never opens unsafe links', async (state, headline) => {
    const inspectMcpServer = vi.fn().mockResolvedValue(server({
      authState: { state, checkedAt: null, message: '' },
      toolDiscovery: { status: 'failed', message: 'Needs auth', output: [], authUrl: 'https://user:pw@login.example' },
    }));
    const onRequestAuth = vi.fn();
    mount({ inspectMcpServer } as Partial<ApiClient>, { onRequestAuth });
    expect(await screen.findByText(headline)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open authentication' }));
    expect(onRequestAuth).toHaveBeenCalledOnce();
  });

  it('explains missing or invalid browser sign-in links', async () => {
    const inspectMcpServer = vi.fn()
      .mockResolvedValueOnce(server({ toolDiscovery: { status: 'failed', message: null, output: [], authRequired: true, authUrl: 'not a url' } }))
      .mockResolvedValueOnce(server({ toolDiscovery: { status: 'failed', message: null, output: [], authRequired: true, authUrl: null } }));
    mount({ inspectMcpServer } as Partial<ApiClient>, { mode: 'auth' });
    expect(await screen.findByText(/The supplied link could not be opened safely/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry discovery' }));
    await waitFor(() => expect(inspectMcpServer).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/did not provide a usable browser sign-in link/)).toBeInTheDocument();
    expect(screen.queryByText(/could not be opened safely/)).toBeNull();
  });

  it('opens a reported sign-in page for servers without native sign-in', async () => {
    const inspectMcpServer = vi.fn().mockResolvedValue(server({
      toolDiscovery: { status: 'failed', message: null, output: [], authRequired: true, authUrl: 'https://login.example/a' },
    }));
    const h = mount({ inspectMcpServer } as Partial<ApiClient>, { mode: 'auth' });
    fireEvent.click(await screen.findByRole('button', { name: 'Authenticate' }));
    expect(h.onOpenAuth).toHaveBeenCalledWith('https://login.example/a');
    expect(screen.getByText(/Complete sign-in, then refresh tools/)).toBeInTheDocument();
  });

  it('counts tools, reports an empty inventory and shows inspection errors', async () => {
    const inspectMcpServer = vi.fn()
      .mockResolvedValueOnce(server({ tools: [{ name: 'a', description: null, enabled: true }, { name: 'b', description: null, enabled: true }], toolDiscovery: { status: 'ok', message: null, output: [] } }))
      .mockResolvedValueOnce(server({ tools: [], toolDiscovery: { status: 'ok', message: null, output: [] } }))
      .mockRejectedValueOnce(new Error('Spawn failed'));
    mount({ inspectMcpServer } as Partial<ApiClient>);
    expect(await screen.findByText('2 tools')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh tools' }));
    expect(await screen.findByText('The server returned no tools.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh tools' }));
    expect(await screen.findByText('Spawn failed')).toBeInTheDocument();
  });

  it('reports a connected server in authentication mode', async () => {
    const inspectMcpServer = vi.fn().mockResolvedValue(server({ tools: [{ name: 'a', description: null, enabled: true }, { name: 'b', description: null, enabled: true }],
      toolDiscovery: { status: 'ok', message: null, output: [] }, authentication: { supported: true, reason: 'Native sign-in' } as never }));
    mount({ inspectMcpServer } as Partial<ApiClient>, { mode: 'auth' });
    expect(await screen.findByText('Connected — signed in and listed 2 tools.')).toBeInTheDocument();
    expect(screen.getByText('Native sign-in')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument();
  });
});

describe('Agency sign-in flow', () => {
  const challenged = (values: Partial<McpServerEntry> = {}) => server({
    authentication: { supported: true } as never, authState: { state: 'required', checkedAt: null, message: '' },
    toolDiscovery: { status: 'failed', message: null, output: [] }, commandPreview: 'agency mcp files', ...values,
  });

  it('starts sign-in, opens the live prompt, polls to completion and refreshes the inventory', async () => {
    const completed = server({ tools: [{ name: 't', description: null, enabled: true }], toolDiscovery: { status: 'ok', message: null, output: [] } });
    const api = {
      inspectMcpServer: vi.fn(),
      startMcpAuthentication: vi.fn().mockResolvedValue(job({ server: challenged() })),
      getMcpAuthentication: vi.fn().mockRejectedValueOnce('poll failed').mockResolvedValue(job({ status: 'completed', message: 'Done', server: completed })),
      cancelMcpAuthentication: vi.fn(),
    };
    const h = mount(api as Partial<ApiClient>, { mode: 'auth', initialServer: challenged() });
    expect(api.inspectMcpServer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Continue Agency sign-in' }));
    expect(await screen.findByText('Device code:')).toHaveTextContent('ABCD');
    fireEvent.click(screen.getByRole('button', { name: 'Authenticate' }));
    expect(h.onOpenAuth).toHaveBeenCalledWith('https://login.example/x');
    expect(screen.getByText(/Waiting for the live connection/)).toBeInTheDocument();
    expect(await screen.findByText(/Could not refresh sign-in status: poll failed/, {}, { timeout: 3000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Retry status/ }));
    expect(await screen.findByText(/Signed in\. The server listed its tools/, {}, { timeout: 3000 })).toBeInTheDocument();
  });

  it('reports start, completion and cancellation failures', async () => {
    const api = {
      inspectMcpServer: vi.fn(),
      startMcpAuthentication: vi.fn()
        .mockRejectedValueOnce('busy')
        .mockResolvedValueOnce(job({ status: 'completed', server: undefined }))
        .mockResolvedValueOnce(job({ status: 'failed', message: 'Denied' }))
        .mockResolvedValueOnce(job()),
      cancelMcpAuthentication: vi.fn().mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce('gone').mockResolvedValueOnce(job({ status: 'cancelled', message: 'Cancelled' })),
      getMcpAuthentication: vi.fn(() => new Promise(() => undefined)),
    };
    mount(api as Partial<ApiClient>, { mode: 'auth', initialServer: challenged({ authState: { state: 'required', checkedAt: null, message: '', interrupted: true } }) });
    const start = () => fireEvent.click(screen.getByRole('button', { name: 'Continue Agency sign-in' }));
    start();
    expect(await screen.findByText(/busy\. Sign-in was not confirmed/)).toBeInTheDocument();
    start();
    expect(await screen.findByText(/ended without a verified tool inventory/)).toBeInTheDocument();
    start();
    expect(await screen.findByText('Denied', { selector: '.error-text' })).toBeInTheDocument();
    start();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel sign-in' }));
    expect(await screen.findByText(/Cancellation was not confirmed: timeout/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel sign-in' }));
    expect(await screen.findByText(/Cancellation was not confirmed: gone/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel sign-in' }));
    expect(await screen.findByText('Cancelled')).toBeInTheDocument();
  });

  it('marks an expired prompt and refuses to open its link', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const api = {
      inspectMcpServer: vi.fn(),
      startMcpAuthentication: vi.fn().mockResolvedValue(job({ expiresAt: new Date(Date.now() + 500).toISOString() })),
      getMcpAuthentication: vi.fn(() => new Promise(() => undefined)),
      cancelMcpAuthentication: vi.fn().mockResolvedValue(job({ status: 'cancelled' })),
    };
    const h = mount(api as Partial<ApiClient>, { mode: 'auth', initialServer: challenged() });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue Agency sign-in' })); await vi.advanceTimersByTimeAsync(0); });
    const open = screen.getByRole('button', { name: 'Authenticate' });
    await act(async () => { vi.setSystemTime(Date.now() + 600); });
    fireEvent.click(open);
    expect(h.onOpenAuth).not.toHaveBeenCalled();
    expect(screen.getByText(/This sign-in prompt has expired\. Check the final connection status/)).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.getByText(/Cancel this attempt, then check tools again/)).toBeInTheDocument();
  });

  it('uses the dialog command preview and reports typed failures', async () => {
    const onObserved = vi.fn();
    const api = {
      inspectMcpServer: vi.fn(),
      startMcpAuthentication: vi.fn().mockRejectedValueOnce(new Error('Port in use')).mockResolvedValue(job({ server: server({ authentication: { supported: true } as never, toolDiscovery: { status: 'failed', message: null, output: [], authRequired: true } }) })),
      getMcpAuthentication: vi.fn().mockRejectedValue(new Error('Status offline')),
      cancelMcpAuthentication: vi.fn().mockResolvedValue(job({ status: 'cancelled' })),
    };
    mount(api as Partial<ApiClient>, { mode: 'auth', onObserved, initialServer: server({ commandPreview: 'agency mcp files', authentication: { supported: true } as never,
      toolDiscovery: { status: 'failed', message: null, output: [], authRequired: true } }) });
    fireEvent.click(screen.getByRole('button', { name: 'Continue Agency sign-in' }));
    expect(await screen.findByText(/Port in use\. Sign-in was not confirmed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continue Agency sign-in' }));
    expect(await screen.findByText('agency mcp files', { selector: 'code' })).toBeInTheDocument();
    expect(onObserved).toHaveBeenCalled();
    expect(await screen.findByText(/Could not refresh sign-in status: Status offline/, {}, { timeout: 3000 })).toBeInTheDocument();
  });

  it('treats a prompt that is already expired as expired', async () => {
    const api = {
      inspectMcpServer: vi.fn(),
      startMcpAuthentication: vi.fn().mockResolvedValueOnce(job({ expiresAt: 'invalid' })).mockResolvedValue(job({ expiresAt: new Date(Date.now() - 1000).toISOString(), authUrl: 'http://login.example' })),
      getMcpAuthentication: vi.fn(() => new Promise(() => undefined)),
      cancelMcpAuthentication: vi.fn().mockResolvedValue(job({ status: 'cancelled' })),
    };
    mount(api as Partial<ApiClient>, { mode: 'auth', initialServer: challenged() });
    fireEvent.click(screen.getByRole('button', { name: 'Continue Agency sign-in' }));
    expect(await screen.findByText(/Cancel this attempt, then check tools again/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel sign-in' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Continue Agency sign-in' }));
    expect(await screen.findByText(/Cancel this attempt, then check tools again/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Authenticate' })).toBeNull();
  });

  it('cancels pending sign-in when closed, including one that starts after closing', async () => {
    let started!: (value: McpAuthenticationJob) => void;
    let startedDone!: (value: McpAuthenticationJob) => void;
    const api = {
      inspectMcpServer: vi.fn(),
      startMcpAuthentication: vi.fn()
        .mockImplementationOnce(() => new Promise((resolve) => { started = resolve; }))
        .mockImplementationOnce(() => new Promise((resolve) => { startedDone = resolve; }))
        .mockResolvedValue(job({ id: 'second' })),
      getMcpAuthentication: vi.fn(() => new Promise(() => undefined)),
      cancelMcpAuthentication: vi.fn().mockRejectedValue(new Error('offline')),
    };
    const first = mount(api as Partial<ApiClient>, { mode: 'auth', initialServer: challenged() });
    fireEvent.click(screen.getByRole('button', { name: 'Continue Agency sign-in' }));
    first.unmount();
    await act(async () => { started(job({ id: 'late' })); });
    await waitFor(() => expect(first.onBackgroundError).toHaveBeenCalledWith(expect.stringContaining('after its dialog closed')));
    const finished = mount(api as Partial<ApiClient>, { mode: 'auth', initialServer: challenged() });
    fireEvent.click(screen.getByRole('button', { name: 'Continue Agency sign-in' }));
    finished.unmount();
    await act(async () => { startedDone(job({ id: 'done', status: 'failed' })); });
    expect(api.cancelMcpAuthentication).toHaveBeenCalledTimes(1);
    const second = mount(api as Partial<ApiClient>, { mode: 'auth', initialServer: challenged() });
    fireEvent.click(screen.getByRole('button', { name: 'Continue Agency sign-in' }));
    await screen.findByRole('button', { name: 'Cancel sign-in' });
    second.unmount();
    await waitFor(() => expect(second.onBackgroundError).toHaveBeenCalledWith(expect.stringContaining('Could not confirm cancellation of files sign-in.')));
  });
});
