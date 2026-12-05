import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { IdeCapabilityList } from '../../lib/ide-commands.js';
import { ConsoleControlSection } from './console-control-section.js';
import { StartupAnswersSection } from './startup-answers-section.js';

afterEach(cleanup);

const list: IdeCapabilityList = {
  enabled: true,
  capabilities: [
    { id: 'get_context', title: 'Read session context', description: 'Context.', category: 'context', params: {}, backend: true, enabled: true, requiresApproval: false },
    { id: 'navigate', title: 'Switch page', description: 'Switch.', category: 'navigation', params: {}, enabled: true, requiresApproval: false },
    { id: 'custom', title: 'Custom', description: 'Other.', category: 'other', params: {}, enabled: false, requiresApproval: true },
  ],
};

it('switches console control, each capability and its approval', async () => {
  const updateIdeCapabilities = vi.fn().mockResolvedValue({ ...list, enabled: false });
  const api = { getIdeCapabilities: vi.fn().mockResolvedValue(list), updateIdeCapabilities } as unknown as ApiClient;
  render(<ApiProvider value={api}><ConsoleControlSection /></ApiProvider>);
  expect(await screen.findByText('Switch page')).toBeVisible();
  expect(screen.getByText('Navigation')).toBeVisible();
  expect(screen.getByText('other')).toBeVisible();
  expect(screen.getByText('ide_navigate')).toBeVisible();
  fireEvent.click(screen.getByRole('switch', { name: 'Allow Switch page' }));
  expect(updateIdeCapabilities).toHaveBeenCalledWith({ commands: { navigate: false } });
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Let consoles control the IDE' })).toHaveAttribute('aria-checked', 'false'));
  updateIdeCapabilities.mockResolvedValueOnce(list);
  fireEvent.click(screen.getByRole('switch', { name: 'Let consoles control the IDE' }));
  expect(updateIdeCapabilities).toHaveBeenLastCalledWith({ enabled: true });
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Ask before Switch page' })).not.toBeDisabled());
  updateIdeCapabilities.mockRejectedValueOnce(new Error('Save failed'));
  fireEvent.click(screen.getByRole('switch', { name: 'Ask before Switch page' }));
  expect(updateIdeCapabilities).toHaveBeenLastCalledWith({ approvals: { navigate: true } });
  expect(await screen.findByText('Save failed')).toBeVisible();
  updateIdeCapabilities.mockRejectedValueOnce('down');
  fireEvent.click(screen.getByRole('switch', { name: 'Ask before Switch page' }));
  expect(await screen.findByText('down')).toBeVisible();
});

it('reports console control that cannot be read', async () => {
  const api = { getIdeCapabilities: vi.fn().mockRejectedValue(new Error('Offline')) } as unknown as ApiClient;
  const view = render(<ApiProvider value={api}><ConsoleControlSection /></ApiProvider>);
  expect(screen.getByText('Loading…')).toBeVisible();
  expect(await screen.findByText('Offline')).toBeVisible();
  view.unmount();
  const other = { getIdeCapabilities: vi.fn().mockRejectedValue('nope') } as unknown as ApiClient;
  render(<ApiProvider value={other}><ConsoleControlSection /></ApiProvider>);
  expect(await screen.findByText('nope')).toBeVisible();
});

it('edits, adds, removes and saves answers to setup questions', async () => {
  const answers = [{ id: 'trust-folder', label: 'Trust', pattern: 'Do you trust', keys: '{enter}', enabled: false }];
  const saveStartupAnswers = vi.fn().mockImplementation(async (next) => ({ answers: next }));
  const api = { getStartupAnswers: vi.fn().mockResolvedValue({ answers }), saveStartupAnswers } as unknown as ApiClient;
  render(<ApiProvider value={api}><StartupAnswersSection /></ApiProvider>);
  expect(await screen.findByDisplayValue('Do you trust')).toBeVisible();
  const save = screen.getByRole('button', { name: 'Save answers' });
  expect(save).toBeDisabled();
  fireEvent.click(screen.getByRole('switch', { name: 'Use Trust' }));
  fireEvent.click(screen.getByRole('button', { name: /Add an answer/ }));
  const patterns = screen.getAllByLabelText('Pattern');
  expect(screen.getByText('Enter the text to look for.')).toBeVisible();
  expect(save).toBeDisabled();
  fireEvent.change(patterns[1]!, { target: { value: '(' } });
  expect(screen.getByText('This is not a valid pattern.')).toBeVisible();
  fireEvent.change(patterns[1]!, { target: { value: 'Allow tool' } });
  fireEvent.change(screen.getAllByLabelText('Description')[1]!, { target: { value: 'Allow tools' } });
  fireEvent.change(screen.getAllByLabelText('Keys')[1]!, { target: { value: 'y{enter}' } });
  fireEvent.click(save);
  await waitFor(() => expect(saveStartupAnswers).toHaveBeenCalledWith([
    { ...answers[0], enabled: true },
    { id: 'custom-2', label: 'Allow tools', pattern: 'Allow tool', keys: 'y{enter}', enabled: true },
  ]));
  await waitFor(() => expect(save).toBeDisabled());
  fireEvent.click(screen.getByRole('button', { name: 'Remove Allow tools' }));
  saveStartupAnswers.mockRejectedValueOnce(new Error('Invalid startup answers'));
  fireEvent.click(save);
  expect(await screen.findByText('Invalid startup answers')).toBeVisible();
  saveStartupAnswers.mockRejectedValueOnce('down');
  fireEvent.click(save);
  expect(await screen.findByText('down')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Remove Trust' }));
  fireEvent.click(screen.getByRole('button', { name: /Add an answer/ }));
  expect(screen.getByRole('button', { name: 'Remove this answer' })).toBeVisible();
});

it('reports setup answers that cannot be read', async () => {
  const api = { getStartupAnswers: vi.fn().mockRejectedValue(new Error('Offline')) } as unknown as ApiClient;
  const view = render(<ApiProvider value={api}><StartupAnswersSection /></ApiProvider>);
  expect(await screen.findByText('Offline')).toBeVisible();
  view.unmount();
  const other = { getStartupAnswers: vi.fn().mockRejectedValue('nope') } as unknown as ApiClient;
  render(<ApiProvider value={other}><StartupAnswersSection /></ApiProvider>);
  expect(await screen.findByText('nope')).toBeVisible();
});
