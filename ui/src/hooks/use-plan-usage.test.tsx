import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlanUsage } from './use-plan-usage.js';
import { useIdeUsage } from './use-ide-usage.js';
import type { PlanUsage } from '../lib/types.js';

const api = vi.hoisted(() => ({ getConfig: vi.fn(), getPlanUsage: vi.fn(), getIdeUsage: vi.fn() }));
vi.mock('../app/api-context.js', () => ({ useApi: () => api }));

const usage: PlanUsage = {
  percentUsed: 40, usedAic: 400, totalAic: 1000, availableAic: 600,
  resetInDays: 3, sessionAic: 2, capturedAt: '2026-01-01T00:00:00.000Z',
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  api.getConfig.mockReset().mockResolvedValue({ current: { planUsage: { refreshMinutes: 2 } } });
  api.getPlanUsage.mockReset();
  api.getIdeUsage.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('usePlanUsage', () => {
  it('polls quickly until a snapshot lands, then at the configured cadence', async () => {
    api.getPlanUsage.mockResolvedValueOnce({ status: 'capturing', usage: null, error: null })
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ status: 'ready', usage, error: null });
    const { result } = renderHook(() => usePlanUsage());
    expect(result.current.status).toBe('capturing');
    await waitFor(() => expect(api.getPlanUsage).toHaveBeenCalled());
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    await waitFor(() => expect(result.current.usage).toEqual(usage));
    const calls = api.getPlanUsage.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(api.getPlanUsage.mock.calls.length).toBe(calls);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(api.getPlanUsage.mock.calls.length).toBeGreaterThan(calls);
  });

  it('reports a failure until a snapshot exists and keeps the last snapshot afterwards', async () => {
    api.getConfig.mockRejectedValue(new Error('no config'));
    api.getPlanUsage.mockRejectedValueOnce(new Error('cli broke'))
      .mockRejectedValueOnce('plain failure')
      .mockResolvedValueOnce({ status: 'ready', usage, error: null })
      .mockRejectedValue(new Error('later'));
    const { result } = renderHook(() => usePlanUsage());
    await waitFor(() => expect(result.current).toEqual({ status: 'unavailable', usage: null, error: 'cli broke' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(result.current.error).toBe('plain failure');
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(result.current.usage).toEqual(usage);
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
    expect(result.current.usage).toEqual(usage);
  });

  it('ignores invalid cadences and responses that arrive after unmount', async () => {
    api.getConfig.mockResolvedValue({ current: { planUsage: { refreshMinutes: 0 } } });
    let reject!: (error: unknown) => void;
    api.getPlanUsage.mockReturnValue(new Promise((_, r) => { reject = r; }));
    const { result, unmount } = renderHook(() => usePlanUsage());
    unmount();
    await act(async () => { reject(new Error('late')); });
    expect(result.current.status).toBe('capturing');
  });
});

describe('useIdeUsage', () => {
  it('refetches on each signal and ignores failures and stale results', async () => {
    api.getIdeUsage.mockResolvedValueOnce({ totals: { credits: 1 } }).mockRejectedValueOnce(new Error('x'));
    const { result, rerender, unmount } = renderHook(({ signal }) => useIdeUsage(signal), { initialProps: { signal: 1 } });
    await waitFor(() => expect(result.current).toEqual({ totals: { credits: 1 } }));
    rerender({ signal: 2 });
    await waitFor(() => expect(api.getIdeUsage).toHaveBeenCalledTimes(2));
    expect(result.current).toEqual({ totals: { credits: 1 } });
    let resolve!: (value: unknown) => void;
    api.getIdeUsage.mockReturnValue(new Promise((r) => { resolve = r; }));
    rerender({ signal: 3 });
    unmount();
    await act(async () => { resolve({ totals: { credits: 9 } }); });
    expect(result.current).toEqual({ totals: { credits: 1 } });
  });
});
