import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import { SettingsSearch } from './settings-search.js';
import { AutomationReadinessProvider } from '../../app/automation-readiness.js';

function setup(searchSettings = vi.fn().mockResolvedValue({ suggestions: [], limited: false })) {
  const onOpen = vi.fn();
  render(<ApiProvider value={{ searchSettings } as unknown as ApiClient}><SettingsSearch onOpen={onOpen}
    schema={{ meta: { kind: 'object', fields: { size: { kind: 'number', description: 'Parallel workers', default: 'NEVER SEND VALUES' } } } }} />
  </ApiProvider>);
  return { onOpen, searchSettings, input: screen.getByRole('searchbox', { name: 'Find a setting' }) };
}
describe('SettingsSearch', () => {
  it('offers immediate metadata matches and AI-ranked natural-language suggestions without applying values', async () => {
    const searchSettings = vi.fn().mockResolvedValue({ suggestions: [
      { id: 'meta.size', label: 'Parallel capacity', description: 'Workers', reason: 'Reduce parallel workers to use less memory.' },
      { id: 'invented', label: 'Invented', reason: 'No' },
    ], limited: false });
    const { input, onOpen } = setup(searchSettings);
    fireEvent.change(input, { target: { value: 'parallel' } });
    fireEvent.click(screen.getByRole('button', { name: /Meta.*Size/ }));
    expect(onOpen).toHaveBeenLastCalledWith('meta.size');
    expect(searchSettings).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'my computer is struggling' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search with AI' }));
    const suggestion = await screen.findByRole('button', { name: /Parallel capacity/ });
    expect(screen.queryByText('Invented')).toBeNull();
    fireEvent.click(suggestion);
    expect(onOpen).toHaveBeenLastCalledWith('meta.size');
    expect(searchSettings.mock.calls[0][0]).not.toHaveProperty('namespaces');
    expect(JSON.stringify(searchSettings.mock.calls[0][0])).not.toContain('NEVER SEND VALUES');
  });
  it('always searches every setting and section and filters unknown AI results', async () => {
    const searchSettings = vi.fn().mockResolvedValue({ suggestions: [
      { id: 'ui:invented', label: 'Wrong section', reason: 'No' },
      { id: 'ui:metasessions', label: 'Metasessions', reason: 'Worker capacity' },
      { id: 'ui:appearance', label: 'Appearance', reason: 'Motion settings' },
    ], limited: true });
    const { input } = setup(searchSettings);
    expect(screen.queryByRole('radiogroup')).toBeNull();
    fireEvent.change(input, { target: { value: 'workers' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search with AI' }));
    expect(await screen.findByText(/Some advanced metadata was omitted/)).toBeInTheDocument();
    expect(searchSettings.mock.calls[0][0]).not.toHaveProperty('namespaces');
    expect(searchSettings.mock.calls[0][0].ui.map((entry: { id: string }) => entry.id)).toEqual(expect.arrayContaining(['ui:appearance', 'ui:metasessions', 'ui:teams']));
    expect(screen.queryByText('Wrong section')).toBeNull();
    expect(screen.getByText('Metasessions')).toBeInTheDocument();
    expect(screen.getByText('Appearance')).toBeInTheDocument();
  });
  it('ignores stale requests after typing', async () => {
    let resolve!: (value: unknown) => void;
    const { input } = setup(vi.fn(() => new Promise((done) => { resolve = done; })));
    fireEvent.change(input, { target: { value: 'old question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search with AI' }));
    expect(screen.getByRole('button', { name: /Searching/ })).toBeDisabled();
    fireEvent.change(input, { target: { value: 'new question' } });
    await act(async () => resolve({ suggestions: [{ id: 'meta.size', label: 'Stale suggestion' }], limited: false }));
    expect(screen.queryByText('Stale suggestion')).toBeNull();
    expect(screen.getByRole('button', { name: 'Search with AI' })).toBeEnabled();
  });
  it('offers example searches that run AI search directly and hide once typing starts', async () => {
    const { input, searchSettings } = setup();
    const examples = screen.getByRole('group', { name: 'Example searches' });
    fireEvent.click(within(examples).getByRole('button', { name: 'use less memory' }));
    expect(input).toHaveValue('use less memory');
    await waitFor(() => expect(searchSettings).toHaveBeenCalledWith(expect.objectContaining({ query: 'use less memory' })));
    expect(screen.queryByRole('group', { name: 'Example searches' })).toBeNull();
  });
  it('keeps direct matches available after an unavailable AI search', async () => {
    const { input } = setup(vi.fn().mockRejectedValue(new Error('offline')));
    fireEvent.change(input, { target: { value: 'parallel' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search with AI' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('AI search is unavailable'));
    expect(screen.getByRole('button', { name: /Meta.*Size/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Search with AI' })).toBeEnabled();
  });
  it('clears the query and results with Escape or the clear button', () => {
    const { input } = setup();
    fireEvent.change(input, { target: { value: 'parallel' } });
    expect(screen.getByRole('button', { name: /Meta.*Size/ })).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input).toHaveValue('');
    expect(screen.queryByRole('button', { name: /Meta.*Size/ })).toBeNull();
    fireEvent.change(input, { target: { value: 'parallel' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(input).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
  });
});

describe('SettingsSearch readiness and guards', () => {
  it('keeps name matches but disables AI search until a CLI is ready', async () => {
    const api = {
      searchSettings: vi.fn(),
      getProviderBootstrap: vi.fn().mockResolvedValue({ defaultProvider: 'cli', providers: [{ id: 'cli', installed: true, automation: { supported: false, reason: 'Not ready.' } }] }),
    };
    render(<ApiProvider value={api as unknown as ApiClient}><AutomationReadinessProvider>
      <SettingsSearch onOpen={vi.fn()} schema={{ empty: { kind: 'object' }, meta: { kind: 'object', fields: { size: { kind: 'number' } } } }} />
    </AutomationReadinessProvider></ApiProvider>);
    expect(await screen.findByText('AI search needs a ready CLI. Name matches still appear as you type.')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find a setting' }), { target: { value: 'size' } });
    expect(screen.getByRole('button', { name: /Search with AI/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Search with AI/ })).toHaveAttribute('title', 'AI search needs a ready CLI');
    expect(screen.getByRole('button', { name: /Meta.*Size/ })).toBeInTheDocument();
  });

  it('does not ask AI about very short queries or while a search is running', async () => {
    let resolve!: (value: unknown) => void;
    const { input, searchSettings } = setup(vi.fn(() => new Promise((done) => { resolve = done; })));
    fireEvent.change(input, { target: { value: 'a' } });
    fireEvent.submit(input.closest('form')!);
    expect(searchSettings).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'parallel' } });
    fireEvent.submit(input.closest('form')!);
    fireEvent.submit(input.closest('form')!);
    expect(searchSettings).toHaveBeenCalledOnce();
    await act(async () => resolve({ suggestions: [], limited: false }));
  });
});