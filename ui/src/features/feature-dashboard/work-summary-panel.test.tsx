import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { FeatureWorkSummary, SessionWorkSummary } from '../../lib/types.js';
import { FeatureWorkSummaryPanel } from './work-summary.js';

function session(overrides: Partial<SessionWorkSummary> = {}): SessionWorkSummary {
  return {
    sessionId: 's1',
    prompt: '',
    status: 'completed',
    createdAt: '2024-01-01T00:00:00Z',
    summary: null,
    checkpoints: [],
    ...overrides,
  };
}

function renderPanel(getFeatureWorkSummary: ApiClient['getFeatureWorkSummary']) {
  const client = { getFeatureWorkSummary } as unknown as ApiClient;
  return render(
    <ApiProvider value={client}>
      <FeatureWorkSummaryPanel featureId="f1" />
    </ApiProvider>,
  );
}

describe('FeatureWorkSummaryPanel', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows a loader first and then an empty state when no sessions exist', async () => {
    let resolve!: (value: FeatureWorkSummary) => void;
    const load = vi.fn(() => new Promise<FeatureWorkSummary>((r) => { resolve = r; }));
    renderPanel(load);
    expect(screen.getByRole('button', { name: 'Refresh work summary' })).toBeDisabled();
    expect(screen.getByText('Refreshing work summary')).toBeInTheDocument();
    // Auto-refresh does not stack a second request while one is in flight.
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => { resolve({ featureId: 'f1', sessions: [] } as FeatureWorkSummary); });
    expect(screen.getByText(/No sessions yet/)).toBeInTheDocument();
  });

  it('renders sessions, checkpoints and summaries, and collapses a session', async () => {
    const load = vi.fn().mockResolvedValue({
      featureId: 'f1',
      sessions: [
        session({
          sessionId: 'a',
          prompt: 'Build login',
          checkpoints: [{ number: 1, title: 'Scaffold', overview: 'Created files', createdAt: '2024-01-01T00:00:00Z' }],
        }),
        session({
          sessionId: 'b',
          summary: 'Fixed the bug',
          checkpoints: [{ number: 1, title: 'Patch', overview: 'Hidden overview', createdAt: '2024-01-01T00:00:00Z' }],
        }),
        session({ sessionId: 'c' }),
        session({ sessionId: 'd', summary: 'Only a summary' }),
        session({ sessionId: 'e', checkpoints: [{ number: 2, title: 'No overview', overview: '', createdAt: '2024-01-01T00:00:00Z' }] }),
      ],
    } as unknown as FeatureWorkSummary);
    renderPanel(load);
    await act(async () => {});

    expect(screen.getByText('Build login')).toBeInTheDocument();
    expect(screen.getByText('Created files')).toBeInTheDocument();
    expect(screen.getByText('Fixed the bug')).toBeInTheDocument();
    expect(screen.queryByText('Hidden overview')).not.toBeInTheDocument();
    expect(screen.getAllByText('No checkpoints recorded yet for this session.')).toHaveLength(1);
    expect(screen.getByText('No overview')).toBeInTheDocument();

    const head = screen.getByText('Build login').closest('button')!;
    expect(head).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(head);
    expect(head).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Created files')).not.toBeInTheDocument();
  });

  it('refreshes manually and automatically and surfaces load errors', async () => {
    const load = vi.fn()
      .mockResolvedValueOnce({ featureId: 'f1', sessions: [] })
      .mockResolvedValueOnce({ featureId: 'f1', sessions: [] })
      .mockRejectedValueOnce(new Error('summary offline'));
    renderPanel(load);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Refresh work summary' }));
    await act(async () => {});
    expect(load).toHaveBeenCalledTimes(2);
    await act(async () => { vi.advanceTimersByTime(10_000); });
    await act(async () => {});
    expect(load).toHaveBeenCalledTimes(3);
    expect(screen.getByRole('alert')).toHaveTextContent('summary offline');
  });
});
