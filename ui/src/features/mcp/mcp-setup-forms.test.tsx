import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { McpCommandOptionsInfo, McpServerEntry } from '../../lib/types.js';
import { McpBuiltinSetup } from './mcp-builtin-setup.js';
import { McpServerForm } from './mcp-server-form.js';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const entry = (values: Partial<McpServerEntry> = {}) => ({
  name: 'ado', displayName: 'Azure DevOps', spec: { type: 'stdio' }, source: 'User config',
  capabilities: { add: { supported: true }, edit: { supported: true } }, ...values,
}) as unknown as McpServerEntry;

describe('MCP server form', () => {
  it('validates the name and JSON configuration before saving', async () => {
    const onSubmit = vi.fn().mockRejectedValueOnce(new Error('Server exists')).mockRejectedValueOnce('Duplicate name').mockResolvedValue(undefined);
    render(<McpServerForm categoryLabel="Workspace" onSubmit={onSubmit} onCancel={vi.fn()} />);
    const save = screen.getByRole('button', { name: 'Add server' });
    fireEvent.click(save);
    expect(screen.getByRole('alert')).toHaveTextContent('Name is required');
    fireEvent.change(screen.getByLabelText('Server name'), { target: { value: '  files ' } });
    fireEvent.change(screen.getByLabelText('Configuration (JSON)'), { target: { value: '{ broken' } });
    fireEvent.click(save);
    expect(screen.getByRole('alert')).toHaveTextContent('Configuration must be valid JSON');
    fireEvent.change(screen.getByLabelText('Configuration (JSON)'), { target: { value: '[1]' } });
    fireEvent.click(save);
    expect(screen.getByRole('alert')).toHaveTextContent('Configuration must be a JSON object');
    fireEvent.change(screen.getByLabelText('Configuration (JSON)'), { target: { value: '{"command":"x"}' } });
    fireEvent.click(save);
    expect(await screen.findByRole('alert')).toHaveTextContent('Server exists');
    fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Duplicate name');
    fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
    await waitFor(() => expect(onSubmit).toHaveBeenLastCalledWith({ name: 'files', spec: { command: 'x' } }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('edits an existing server without renaming it and shows its source', () => {
    render(<McpServerForm initial={entry()} categoryLabel="Agency" onSubmit={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText(/Category:/)).toHaveTextContent('Category: Agency - User config');
    expect(screen.getByLabelText('Server name')).toHaveValue('Azure DevOps');
    expect(screen.getByLabelText('Server name')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument();
  });
});

describe('built-in MCP setup', () => {
  function mount(server: McpServerEntry, api: Partial<ApiClient>) {
    const onClose = vi.fn();
    const onConfigured = vi.fn();
    const view = render(<ApiProvider value={api as ApiClient}><McpBuiltinSetup providerId="agency" server={server} onClose={onClose} onConfigured={onConfigured} /></ApiProvider>);
    return { ...view, onClose, onConfigured };
  }
  const options = (values: Partial<McpCommandOptionsInfo> = {}): McpCommandOptionsInfo => ({
    command: 'agency mcp ado', options: [{ flag: '--org', description: 'Org' }], examples: ['--org contoso'], cachedAt: null, stale: false, ...values,
  });

  it('rejects multi-line or command-like arguments and saves only once', async () => {
    let finish!: (value: unknown) => void;
    const configureMcpBuiltin = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    const h = mount(entry({ builtinName: 'ado', catalog: true } as Partial<McpServerEntry>), {
      getMcpCommandOptions: vi.fn().mockResolvedValue(options({ message: 'Fetched now' })), configureMcpBuiltin,
    } as Partial<ApiClient>);
    expect(await screen.findByText('Options from installed Agency.')).toBeInTheDocument();
    expect(screen.getByText('Fetched now')).toBeInTheDocument();
    expect(screen.queryByRole('note')).toBeNull();
    const input = screen.getByLabelText('Server arguments');
    expect(input).toHaveAttribute('placeholder', '--organization myorg');
    fireEvent.change(input, { target: { value: 'x'.repeat(4097) } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByText(/Enter one line of arguments/)).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'ado --org x' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByText(/Enter options only/)).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "--org o'brien" } });
    expect(screen.getByText(/'ado --org o''brien'/)).toBeInTheDocument();
    fireEvent.submit(input.closest('form')!);
    fireEvent.submit(input.closest('form')!);
    expect(configureMcpBuiltin).toHaveBeenCalledOnce();
    expect(screen.getByText('Running setup and verifying saved settings...')).toBeInTheDocument();
    await act(async () => { finish({ servers: [] }); });
    expect(h.onConfigured).toHaveBeenCalledWith({ servers: [] });
    expect(screen.getByRole('status')).toHaveTextContent('Saved.');
    fireEvent.submit(input.closest('form')!);
    expect(configureMcpBuiltin).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(h.onClose).toHaveBeenCalledOnce();
  });

  it('reports configuration and option failures and retries options', async () => {
    const getMcpCommandOptions = vi.fn().mockRejectedValueOnce(new Error('catalog offline')).mockRejectedValueOnce('still offline').mockResolvedValue(options());
    mount(entry({ name: 'files', displayName: undefined, spec: { args: ['x'] } }), {
      getMcpCommandOptions, configureMcpBuiltin: vi.fn().mockRejectedValueOnce(new Error('Write failed')).mockRejectedValueOnce('locked'),
    } as Partial<ApiClient>);
    expect(await screen.findByText('catalog offline')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('Replaces this built-in');
    expect(screen.getByRole('heading', { name: 'Configure files' })).toBeInTheDocument();
    expect(screen.getByLabelText('Server arguments')).toHaveAttribute('placeholder', 'Optional server-specific flags');
    fireEvent.click(screen.getByRole('button', { name: 'Retry options' }));
    expect(await screen.findByText('still offline')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry options' }));
    await screen.findByText('Options from installed Agency.');
    fireEvent.click(screen.getByText('Options', { selector: 'summary' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add --org' }));
    fireEvent.click(screen.getByRole('button', { name: 'Use example --org contoso' }));
    expect(screen.getByLabelText('Server arguments')).toHaveValue('--org contoso');
    fireEvent.click(screen.getByRole('button', { name: 'Configure server' }));
    expect(await screen.findByText('Write failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Configure server' }));
    expect(await screen.findByText('locked')).toBeInTheDocument();
  });

  it('refreshes stale cached options a bounded number of times', async () => {
    vi.useFakeTimers();
    const getMcpCommandOptions = vi.fn().mockResolvedValue(options({ stale: true }));
    mount(entry({ catalog: true, builtinName: undefined } as Partial<McpServerEntry>), { getMcpCommandOptions } as Partial<ApiClient>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('Refreshing cached options.')).toBeInTheDocument();
    for (let attempt = 0; attempt < 6; attempt += 1) await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(getMcpCommandOptions).toHaveBeenCalledTimes(6);
    expect(screen.getByText('Using cached options.')).toBeInTheDocument();
  });

  it('cannot configure entries without the capability and ignores late option results', async () => {
    let finish!: (value: McpCommandOptionsInfo) => void;
    let fail!: (reason: unknown) => void;
    const getMcpCommandOptions = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    const configureMcpBuiltin = vi.fn();
    const first = mount(entry({ capabilities: { add: { supported: false }, edit: { supported: false } } } as Partial<McpServerEntry>), { getMcpCommandOptions, configureMcpBuiltin } as Partial<ApiClient>);
    expect(screen.getByText('This entry cannot be configured from the IDE.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Configure server' })).toBeDisabled();
    fireEvent.submit(screen.getByLabelText('Server arguments').closest('form')!);
    expect(configureMcpBuiltin).not.toHaveBeenCalled();
    first.unmount();
    mount(entry(), { getMcpCommandOptions } as Partial<ApiClient>).unmount();
    await act(async () => { finish(options()); fail(new Error('late')); });
    expect(getMcpCommandOptions).toHaveBeenCalledTimes(2);
  });
});
