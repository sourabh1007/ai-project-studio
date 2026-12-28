import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import { notify } from '../../lib/toasts.js';
import { NewMonitorDialog } from './new-monitor-dialog.js';

vi.mock('../../lib/toasts.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/toasts.js')>()),
  notify: vi.fn(),
}));

function renderDialog(createAutomation = vi.fn().mockResolvedValue({ id: 'm1', name: 'Build passes' })) {
  const api = { createAutomation } as unknown as ApiClient;
  const onClose = vi.fn();
  const onCreated = vi.fn();
  render(
    <ApiProvider value={api}>
      <NewMonitorDialog onClose={onClose} onCreated={onCreated} />
    </ApiProvider>,
  );
  return { createAutomation, onClose, onCreated };
}

function pick(title: RegExp) {
  const gallery = screen.getByRole('list', { name: 'Monitor templates' });
  fireEvent.click(within(gallery).getByRole('button', { name: title }));
}

describe('NewMonitorDialog', () => {
  it('validates inline, then creates a command monitor from a template', async () => {
    const { createAutomation, onCreated } = renderDialog();
    pick(/Command succeeds/);
    const name = screen.getByLabelText('Name');
    fireEvent.change(name, { target: { value: ' ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create monitor' }));

    expect(await screen.findByText('Give the monitor a name.')).toBeInTheDocument();
    expect(name).toHaveAttribute('aria-invalid', 'true');
    const command = screen.getByLabelText('Command');
    expect(command).toHaveAttribute('aria-invalid', 'true');
    expect(command.getAttribute('aria-describedby')).toContain('-hint');
    expect(createAutomation).not.toHaveBeenCalled();

    fireEvent.change(name, { target: { value: 'Build passes' } });
    fireEvent.change(command, { target: { value: 'npm test' } });
    fireEvent.change(screen.getByLabelText('When it matches'), { target: { value: 'long' } });
    fireEvent.change(screen.getByLabelText('Check'), { target: { value: '60000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create monitor' }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ id: 'm1', name: 'Build passes' }));
    expect(createAutomation).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Build passes',
      mode: 'long',
      intervalMs: 60_000,
      check: { type: 'shell', command: 'npm test', cwd: undefined },
      condition: { type: 'exit-code', equals: 0 },
    }));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success', title: 'Monitor created' }));
  });

  it('switches actions, requiring the action text, and returns to the gallery', async () => {
    const { createAutomation } = renderDialog();
    pick(/GitHub Actions run fails/);
    expect(screen.getAllByText(/\(optional\)/).length).toBeGreaterThan(0);
    const prompt = screen.getByLabelText('Prompt');
    fireEvent.change(screen.getByLabelText('Repository'), { target: { value: 'octo/app' } });
    expect((prompt as HTMLTextAreaElement).value).toContain('octo/app');
    fireEvent.change(prompt, { target: { value: 'My own prompt' } });
    fireEvent.change(screen.getByLabelText('Repository'), { target: { value: 'octo/web' } });
    expect(prompt).toHaveValue('My own prompt');

    fireEvent.change(screen.getByLabelText('Then'), { target: { value: 'command' } });
    const commandText = screen.getByLabelText('Command to run');
    expect(commandText).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Create monitor' }));
    expect(await screen.findByText('Enter the command to run.')).toBeInTheDocument();
    expect(commandText).toHaveAttribute('aria-invalid', 'true');

    fireEvent.change(screen.getByLabelText('Then'), { target: { value: 'record' } });
    expect(screen.queryByLabelText('Command to run')).toBeNull();
    expect(createAutomation).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Templates/ }));
    expect(screen.getByRole('list', { name: 'Monitor templates' })).toBeInTheDocument();
    pick(/AI yes\/no question/);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('list', { name: 'Monitor templates' })).toBeInTheDocument();
  });

  it('shows API failures inline and allows a retry', async () => {
    const createAutomation = vi.fn()
      .mockRejectedValueOnce(new Error('interval too short'))
      .mockRejectedValueOnce('plain failure');
    renderDialog(createAutomation);
    pick(/HTTP endpoint healthy/);
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://x.test/health' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create monitor' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('interval too short');
    fireEvent.click(screen.getByRole('button', { name: 'Create monitor' }));
    expect(await screen.findByText('plain failure')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create monitor' })).toBeEnabled();
  });
});
