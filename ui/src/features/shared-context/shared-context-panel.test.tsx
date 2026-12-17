import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import { ApiError, type ApiClient } from '../../lib/api.js';
import type { ContextStatusPhase, SharedContextDoc } from '../../lib/types.js';
import { SharedContextPanel } from './shared-context-panel.js';

function doc(overrides: Partial<SharedContextDoc> = {}): SharedContextDoc {
  return {
    scope: 'feature',
    scopeId: 'f1',
    content: 'Use tabs.',
    updatedAt: '2026-01-01T00:00:00.000Z',
    updatedBy: 'merge',
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function panel(
  client: Partial<ApiClient>,
  props: { scopeId?: string; hint?: string; livePhase?: ContextStatusPhase } = {},
) {
  return (
    <ApiProvider value={client as ApiClient}>
      <SharedContextPanel
        scope="feature"
        scopeId={props.scopeId ?? 'f1'}
        title="Feature context"
        hint={props.hint}
        livePhase={props.livePhase}
      />
    </ApiProvider>
  );
}

function editor() {
  return screen.getByRole('textbox') as HTMLTextAreaElement;
}

function attach(file: { text: () => Promise<string> } | null) {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: file ? [file] : [] } });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('SharedContextPanel', () => {
  it('loads the document and shows its provenance and hint', async () => {
    const client = { getSharedContext: vi.fn().mockResolvedValue(doc()) };
    render(panel(client, { hint: 'Applies to this feature' }));
    expect(screen.getByText('Applies to this feature')).toBeInTheDocument();
    await waitFor(() => expect(editor().value).toBe('Use tabs.'));
    expect(screen.getByText(/AI-curated from sessions/)).toBeInTheDocument();
    expect(client.getSharedContext).toHaveBeenCalledWith('feature', 'f1');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('shows an empty editor when no context exists yet', async () => {
    const client = { getSharedContext: vi.fn().mockResolvedValue(null) };
    render(panel(client));
    expect(await screen.findByPlaceholderText(/No shared context yet/)).toHaveValue('');
    expect(screen.queryByText(/Manually edited|Imported|AI-curated/)).not.toBeInTheDocument();
  });

  it('reports a load failure, keeps save disabled and retries', async () => {
    const client = {
      getSharedContext: vi
        .fn()
        .mockRejectedValueOnce('offline')
        .mockResolvedValueOnce(doc({ updatedBy: 'manual' })),
    };
    render(panel(client));
    expect(await screen.findByText('offline')).toBeInTheDocument();
    expect(editor()).toHaveAttribute('placeholder', expect.stringContaining('could not be loaded'));
    fireEvent.change(editor(), { target: { value: 'draft' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Retry loading context/ }));
    expect(await screen.findByText(/Manually edited/)).toBeInTheDocument();
    expect(screen.queryByText('offline')).not.toBeInTheDocument();
  });

  it('reports Error load failures by message', async () => {
    const client = { getSharedContext: vi.fn().mockRejectedValue(new Error('boom')) };
    render(panel(client));
    expect(await screen.findByText('boom')).toBeInTheDocument();
  });

  it('saves an edited draft and clears the dirty state', async () => {
    const saved = doc({ content: 'Use spaces.', updatedBy: 'import' });
    const client = {
      getSharedContext: vi.fn().mockResolvedValue(doc()),
      saveSharedContext: vi.fn().mockResolvedValue(saved),
    };
    render(panel(client));
    await waitFor(() => expect(editor().value).toBe('Use tabs.'));
    fireEvent.change(editor(), { target: { value: 'Use spaces.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Imported/)).toBeInTheDocument();
    expect(client.saveSharedContext).toHaveBeenCalledWith('feature', 'f1', 'Use spaces.');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('keeps edits typed while a save is in flight', async () => {
    const pending = deferred<SharedContextDoc>();
    const client = {
      getSharedContext: vi.fn().mockResolvedValue(doc()),
      saveSharedContext: vi.fn().mockReturnValue(pending.promise),
    };
    render(panel(client));
    await waitFor(() => expect(editor().value).toBe('Use tabs.'));
    fireEvent.change(editor(), { target: { value: 'first' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    fireEvent.change(editor(), { target: { value: 'first and more' } });
    await act(async () => pending.resolve(doc({ content: 'first' })));
    expect(editor().value).toBe('first and more');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('surfaces save errors without flagging a conflict', async () => {
    const client = {
      getSharedContext: vi.fn().mockResolvedValue(doc()),
      saveSharedContext: vi.fn().mockRejectedValue(new ApiError(500, 'server down')),
    };
    render(panel(client));
    await waitFor(() => expect(editor().value).toBe('Use tabs.'));
    fireEvent.change(editor(), { target: { value: 'edit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('server down')).toBeInTheDocument();
    expect(screen.queryByText(/changed in the background/)).not.toBeInTheDocument();
    expect(client.getSharedContext).toHaveBeenCalledTimes(1);
  });

  it('reports non-Error save failures as text', async () => {
    const client = {
      getSharedContext: vi.fn().mockResolvedValue(doc()),
      saveSharedContext: vi.fn().mockRejectedValue('plain failure'),
    };
    render(panel(client));
    await waitFor(() => expect(editor().value).toBe('Use tabs.'));
    fireEvent.change(editor(), { target: { value: 'edit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('plain failure')).toBeInTheDocument();
  });

  it('preserves the draft on a 409 conflict and can replace or adopt the latest', async () => {
    const client = {
      getSharedContext: vi.fn().mockResolvedValue(null),
      saveSharedContext: vi
        .fn()
        .mockRejectedValueOnce(new ApiError(409, 'stale'))
        .mockResolvedValueOnce(doc({ content: 'mine' })),
    };
    render(panel(client));
    await screen.findByPlaceholderText(/No shared context yet/);
    fireEvent.change(editor(), { target: { value: 'mine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByText(/changed in the background/);
    expect(alert).toHaveTextContent('(Empty context)');
    expect(client.getSharedContext).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Replace latest with draft' }));
    await waitFor(() => expect(screen.queryByText(/changed in the background/)).not.toBeInTheDocument());
    expect(client.saveSharedContext).toHaveBeenCalledTimes(2);
  });

  it('flags a background change under an unsaved draft and adopts the latest on request', async () => {
    const client = {
      getSharedContext: vi
        .fn()
        .mockResolvedValueOnce(doc())
        .mockResolvedValueOnce(doc({ content: 'Server rewrite' })),
    };
    const view = render(panel(client, { livePhase: 'idle' }));
    await waitFor(() => expect(editor().value).toBe('Use tabs.'));
    fireEvent.change(editor(), { target: { value: 'local edit' } });
    view.rerender(panel(client, { livePhase: 'generating' }));
    expect(screen.getByRole('status')).toHaveTextContent('Generating shared context…');
    view.rerender(panel(client, { livePhase: 'idle' }));
    const alert = await screen.findByText(/changed in the background/);
    expect(alert).toHaveTextContent('Server rewrite');
    expect(editor().value).toBe('local edit');
    fireEvent.click(screen.getByRole('button', { name: 'Use latest context' }));
    expect(editor().value).toBe('Server rewrite');
    expect(screen.queryByText(/changed in the background/)).not.toBeInTheDocument();
  });

  it('animates live merge phases and flashes a brief update confirmation', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const client = { getSharedContext: vi.fn().mockResolvedValue(doc()) };
    const view = render(panel(client));
    await waitFor(() => expect(editor().value).toBe('Use tabs.'));
    view.rerender(panel(client, { livePhase: 'saving' }));
    expect(screen.getByRole('status')).toHaveTextContent('Saving context…');
    view.rerender(panel(client, { livePhase: 'sharing' }));
    expect(screen.getByRole('status')).toHaveTextContent('Sharing with live sessions…');
    view.rerender(panel(client, { livePhase: 'idle' }));
    expect(screen.getByText('✓ Context updated')).toBeInTheDocument();
    await waitFor(() => expect(client.getSharedContext).toHaveBeenCalledTimes(2));
    act(() => {
      vi.advanceTimersByTime(2300);
    });
    expect(screen.queryByText('✓ Context updated')).not.toBeInTheDocument();
    expect(screen.getByText(/AI-curated from sessions/)).toBeInTheDocument();
  });

  it('does not refetch when an idle panel switches scope while still idle', async () => {
    const client = { getSharedContext: vi.fn().mockResolvedValue(doc()) };
    const view = render(panel(client, { livePhase: 'idle' }));
    await waitFor(() => expect(client.getSharedContext).toHaveBeenCalledTimes(1));
    view.rerender(panel(client, { livePhase: 'idle', scopeId: 'f2' }));
    await waitFor(() => expect(client.getSharedContext).toHaveBeenCalledTimes(2));
    expect(client.getSharedContext).toHaveBeenLastCalledWith('feature', 'f2');
    expect(screen.queryByText('✓ Context updated')).not.toBeInTheDocument();
  });

  it('ignores responses from superseded loads', async () => {
    const first = deferred<SharedContextDoc | null>();
    const second = deferred<SharedContextDoc | null>();
    const failedFirst = deferred<SharedContextDoc | null>();
    const failedSecond = deferred<SharedContextDoc | null>();
    const client = {
      getSharedContext: vi
        .fn()
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise)
        .mockReturnValueOnce(failedFirst.promise)
        .mockReturnValueOnce(failedSecond.promise),
    };
    const view = render(panel(client, { scopeId: 'a' }));
    // Switching scope cancels the first load.
    view.rerender(panel(client, { scopeId: 'b' }));
    await act(async () => first.resolve(doc({ content: 'stale A' })));
    await act(async () => second.resolve(doc({ content: 'fresh B' })));
    expect(editor().value).toBe('fresh B');

    // An active-to-idle merge triggers a reload while another reload is pending.
    view.rerender(panel(client, { scopeId: 'b', livePhase: 'generating' }));
    view.rerender(panel(client, { scopeId: 'b', livePhase: 'idle' }));
    view.rerender(panel(client, { scopeId: 'b', livePhase: 'generating' }));
    view.rerender(panel(client, { scopeId: 'b', livePhase: 'idle' }));
    await act(async () => failedFirst.reject(new Error('stale failure')));
    await act(async () => failedSecond.resolve(doc({ content: 'fresh B' })));
    expect(screen.queryByText('stale failure')).not.toBeInTheDocument();
    expect(editor().value).toBe('fresh B');
  });

  it('ignores a stale load that resolves after a newer one', async () => {
    const first = deferred<SharedContextDoc | null>();
    const second = deferred<SharedContextDoc | null>();
    const client = {
      getSharedContext: vi
        .fn()
        .mockReturnValueOnce(Promise.resolve(doc()))
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise),
    };
    const view = render(panel(client));
    await waitFor(() => expect(editor().value).toBe('Use tabs.'));
    view.rerender(panel(client, { livePhase: 'generating' }));
    view.rerender(panel(client, { livePhase: 'idle' }));
    view.rerender(panel(client, { livePhase: 'saving' }));
    view.rerender(panel(client, { livePhase: 'idle' }));
    await act(async () => second.resolve(doc({ content: 'newest' })));
    await act(async () => first.resolve(doc({ content: 'older' })));
    expect(editor().value).toBe('newest');
  });

  it('restores an unsaved draft from this device and can discard it', async () => {
    const client = { getSharedContext: vi.fn().mockResolvedValue(doc()) };
    const first = render(panel(client));
    await waitFor(() => expect(editor().value).toBe('Use tabs.'));
    fireEvent.change(editor(), { target: { value: 'unsaved idea' } });
    first.unmount();

    render(panel(client));
    expect(await screen.findByText('Restored an unsaved draft from this device.')).toBeInTheDocument();
    expect(editor().value).toBe('unsaved idea');
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
    expect(editor().value).toBe('Use tabs.');
    expect(screen.queryByText(/Restored an unsaved draft/)).not.toBeInTheDocument();
  });

  it('warns when the local draft backup cannot be written', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    const client = { getSharedContext: vi.fn().mockResolvedValue(doc()) };
    render(panel(client));
    await waitFor(() => expect(editor().value).toBe('Use tabs.'));
    fireEvent.change(editor(), { target: { value: 'edit' } });
    expect(await screen.findByText(/Draft backup is unavailable/)).toBeInTheDocument();
  });

  it('attaches a text file into the editor', async () => {
    const client = { getSharedContext: vi.fn().mockResolvedValue(null) };
    render(panel(client));
    await screen.findByPlaceholderText(/No shared context yet/);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const click = vi.spyOn(input, 'click');
    fireEvent.click(screen.getByRole('button', { name: 'Attach file' }));
    expect(click).toHaveBeenCalled();

    attach({ text: () => Promise.resolve('  first file  ') });
    await waitFor(() => expect(editor().value).toBe('first file'));
    attach({ text: () => Promise.resolve('second file') });
    await waitFor(() => expect(editor().value).toBe('first file\n\nsecond file'));
    attach(null);
    expect(editor().value).toBe('first file\n\nsecond file');
  });

  it('rejects empty or unreadable attachments', async () => {
    const client = { getSharedContext: vi.fn().mockResolvedValue(doc()) };
    render(panel(client));
    await waitFor(() => expect(editor().value).toBe('Use tabs.'));
    attach({ text: () => Promise.resolve('   ') });
    expect(await screen.findByText('That file is empty.')).toBeInTheDocument();
    attach({ text: () => Promise.reject(new Error('unreadable')) });
    expect(await screen.findByText('unreadable')).toBeInTheDocument();
    attach({ text: () => Promise.reject('denied') });
    expect(await screen.findByText('denied')).toBeInTheDocument();
    expect(editor().value).toBe('Use tabs.');
  });
});
