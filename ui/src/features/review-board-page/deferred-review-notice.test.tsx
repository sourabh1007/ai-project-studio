import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { PrReview } from '../../lib/types.js';
import { DeferredReviewNotice } from './deferred-review-notice.js';

function review(deferred: boolean, status: 'pending' | 'ready' = 'pending'): PrReview {
  const step = { status, metaSessionId: null, usage: null, failure: null, activity: [], generatedAt: null };
  return {
    featureId: 'feature', repoId: 'repo', pull: { number: 1, title: 'Imported PR', url: 'https://example.test/1' },
    worktreePath: 'C:\\repo', headSha: 'head', baseBranch: 'main', description: null, analysisDeferred: deferred,
    problemStatement: { ...step, content: null, sufficient: false },
    changeGraph: { ...step, projects: [], nodes: [], edges: [] },
    changedFiles: 0, timestamps: { createdAt: '2026-01-01', updatedAt: '2026-01-01' },
  };
}

describe('import-only review preparation', () => {
  afterEach(() => vi.useRealTimers());
  it('does not prepare or analyze an imported PR before explicit confirmation', async () => {
    const api = { getPrReview: vi.fn().mockResolvedValue(review(true)),
      preparePrReview: vi.fn().mockResolvedValue(review(false, 'ready')) } as unknown as ApiClient;
    const onReady = vi.fn();
    render(<ApiProvider value={api}><DeferredReviewNotice featureId="feature" error="Evidence is not ready"
      onReady={onReady} onRetry={vi.fn()} /></ApiProvider>);
    const button = await screen.findByRole('button', { name: 'Prepare review' });
    expect(api.preparePrReview).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(onReady).toHaveBeenCalledOnce());
    expect(api.preparePrReview).toHaveBeenCalledWith('feature');
  });

  it('polls bounded evidence reads after preparation without dispatching duplicate preparation', async () => {
    vi.useFakeTimers();
    const api = { getPrReview: vi.fn().mockResolvedValueOnce(review(true)).mockResolvedValue(review(false, 'ready')),
      preparePrReview: vi.fn().mockResolvedValue(review(false)) } as unknown as ApiClient;
    const onReady = vi.fn();
    render(<ApiProvider value={api}><DeferredReviewNotice featureId="feature" error="Evidence is not ready"
      onReady={onReady} onRetry={vi.fn()} /></ApiProvider>);
    await act(async () => { await Promise.resolve(); });
    fireEvent.click(screen.getByRole('button', { name: 'Prepare review' }));
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole('button', { name: 'Preparation in progress' })).toBeDisabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(onReady).toHaveBeenCalledOnce();
    expect(api.preparePrReview).toHaveBeenCalledOnce();
    expect(api.getPrReview).toHaveBeenCalledTimes(2);
  });

  it('surfaces preparation failures and allows an explicit retry', async () => {
    const api = { getPrReview: vi.fn().mockResolvedValue(review(true)),
      preparePrReview: vi.fn().mockRejectedValueOnce(new Error('Preparation queue is full.')).mockResolvedValue(review(false, 'ready')) } as unknown as ApiClient;
    const onReady = vi.fn();
    render(<ApiProvider value={api}><DeferredReviewNotice featureId="feature" error="Evidence is not ready"
      onReady={onReady} onRetry={vi.fn()} /></ApiProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Prepare review' }));
    await screen.findByText('Preparation queue is full.');
    expect(onReady).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Prepare review' }));
    await waitFor(() => expect(onReady).toHaveBeenCalledOnce());
  });

  it('shows the board error and retry action when the review is neither deferred nor preparing', async () => {
    const api = { getPrReview: vi.fn().mockRejectedValue(new Error('offline')) } as unknown as ApiClient;
    const onRetry = vi.fn();
    render(<ApiProvider value={api}><DeferredReviewNotice featureId="feature" error="Board missing"
      onReady={vi.fn()} onRetry={onRetry} /></ApiProvider>);
    await act(async () => {});
    expect(screen.getByRole('alert')).toHaveTextContent('Board missing');
    fireEvent.click(screen.getByRole('button', { name: /Retry loading board/ }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('resumes watching a preparation already running and reports failed evidence', async () => {
    vi.useFakeTimers();
    const failed = review(false);
    failed.changeGraph = { ...failed.changeGraph, status: 'failed', failure: { message: 'Graph build failed', failedAt: '' } };
    const unexplained = review(false);
    unexplained.changeGraph = { ...unexplained.changeGraph, status: 'failed' };
    let release!: (value: PrReview) => void;
    const getPrReview = vi.fn()
      .mockResolvedValueOnce(review(false))
      .mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }))
      .mockResolvedValueOnce(unexplained)
      .mockResolvedValueOnce(review(false))
      .mockResolvedValueOnce(failed);
    const api = { getPrReview, preparePrReview: vi.fn().mockResolvedValue(review(false)) } as unknown as ApiClient;
    render(<ApiProvider value={api}><DeferredReviewNotice featureId="feature" error={null}
      onReady={vi.fn()} onRetry={vi.fn()} /></ApiProvider>);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole('heading', { name: 'Preparing review evidence' })).toBeInTheDocument();
    // A slow check is not stacked with another poll.
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(getPrReview).toHaveBeenCalledTimes(2);
    await act(async () => { release(review(false)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(screen.getByText('Change evidence preparation failed.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Prepare review' }));
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(screen.getByText('Graph build failed')).toBeInTheDocument();
  });

  it('stops polling with a clear message on check failures and timeouts', async () => {
    vi.useFakeTimers();
    const getPrReview = vi.fn()
      .mockResolvedValueOnce(review(false))
      .mockRejectedValueOnce(new Error('check offline'))
      .mockRejectedValueOnce('opaque')
      .mockResolvedValue(review(false));
    const preparePrReview = vi.fn()
      .mockResolvedValueOnce(review(false))
      .mockRejectedValueOnce('opaque prepare')
      .mockResolvedValue(review(false));
    const api = { getPrReview, preparePrReview } as unknown as ApiClient;
    render(<ApiProvider value={api}><DeferredReviewNotice featureId="feature" error={null}
      onReady={vi.fn()} onRetry={vi.fn()} /></ApiProvider>);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(screen.getByText('check offline')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Prepare review' }));
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(screen.getByText('Could not check review preparation.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Prepare review' }));
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText('Could not prepare review.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Prepare review' }));
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(601_500); });
    expect(screen.getByText(/Preparation is taking longer than expected/)).toBeInTheDocument();
  });

  it('ignores review reads that settle after unmount', async () => {
    vi.useFakeTimers();
    let first!: (value: PrReview) => void;
    let poll!: (value: PrReview) => void;
    let pollFailure!: (reason: unknown) => void;
    const getPrReview = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { first = resolve; }));
    const api = { getPrReview } as unknown as ApiClient;
    const onReady = vi.fn();
    const one = render(<ApiProvider value={api}><DeferredReviewNotice featureId="feature" error={null}
      onReady={onReady} onRetry={vi.fn()} /></ApiProvider>);
    one.unmount();
    await act(async () => { first(review(true)); });

    getPrReview
      .mockResolvedValueOnce(review(false))
      .mockImplementationOnce(() => new Promise((resolve) => { poll = resolve; }))
      .mockResolvedValueOnce(review(false))
      .mockImplementationOnce(() => new Promise((_, reject) => { pollFailure = reject; }));
    const two = render(<ApiProvider value={api}><DeferredReviewNotice featureId="feature" error={null}
      onReady={onReady} onRetry={vi.fn()} /></ApiProvider>);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    two.unmount();
    await act(async () => { poll(review(false, 'ready')); });

    const three = render(<ApiProvider value={api}><DeferredReviewNotice featureId="feature" error={null}
      onReady={onReady} onRetry={vi.fn()} /></ApiProvider>);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    three.unmount();
    await act(async () => { pollFailure(new Error('late failure')); });
    expect(onReady).not.toHaveBeenCalled();
  });
});
