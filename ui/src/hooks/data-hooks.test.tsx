import { act, render, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageCacheProvider } from '../app/page-cache.js';
import { initialLiveState, type LiveState } from '../lib/stream.js';
import { useAutomations } from './use-automations.js';
import { useUsageExplorer } from './use-usage-rollups.js';

const api = vi.hoisted(() => ({
  listAutomations: vi.fn(),
  getUsageRollup: vi.fn(),
  getIdeUsageRollup: vi.fn(),
  getIdeActivity: vi.fn(),
}));
vi.mock('../app/api-context.js', () => ({ useApi: () => api }));

const scope = {};
const wrapper = ({ children }: { children: ReactNode }) => <PageCacheProvider scope={scope}>{children}</PageCacheProvider>;

beforeEach(() => Object.values(api).forEach((fn) => fn.mockReset()));
afterEach(() => vi.useRealTimers());

describe('useAutomations', () => {
  const live = (patch: Partial<LiveState>): LiveState => ({ ...initialLiveState, ...patch });

  it('merges the persisted snapshot with newer live events and reuses it on remount', async () => {
    api.listAutomations.mockResolvedValue({
      automations: [{ id: 'a', name: 'snap', updatedAt: '2026-01-02' }, { id: 'b', name: 'only-snap' }],
      subagents: [{ id: 's', name: 'sub', updatedAt: '2026-01-01' }],
    });
    const state = live({
      automations: { a: { id: 'a', name: 'stale-live', updatedAt: '2026-01-01' }, b: { id: 'b', name: 'undated-live' }, c: { id: 'c', name: 'live-only' } },
      subagents: { s: { id: 's', name: 'fresh-live', updatedAt: '2026-01-03' } },
    } as unknown as Partial<LiveState>);
    let current!: ReturnType<typeof useAutomations>;
    function Probe({ state: value }: { state: LiveState }) { current = useAutomations(value); return null; }
    const view = render(wrapper({ children: <Probe key="1" state={state} /> }));
    expect(current.loading).toBe(true);
    await waitFor(() => expect(current.loading).toBe(false));
    expect(current.automations.map((a) => (a as unknown as { name: string }).name).sort()).toEqual(['live-only', 'only-snap', 'snap']);
    expect(current.subagents.map((s) => (s as unknown as { name: string }).name)).toEqual(['fresh-live']);

    api.listAutomations.mockReturnValue(new Promise(() => {}));
    view.rerender(wrapper({ children: <Probe key="2" state={live({})} /> }));
    expect(current.automations).toHaveLength(2);
  });

  it('reports load errors, reloads on demand and ignores results after unmount', async () => {
    api.listAutomations.mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce('plain');
    const { result, unmount } = renderHook(() => useAutomations(live({})));
    await waitFor(() => expect(result.current.error).toBe('down'));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.error).toBe('plain'));
    let resolve!: (value: unknown) => void;
    api.listAutomations.mockReturnValue(new Promise((r) => { resolve = r; }));
    act(() => result.current.reload());
    unmount();
    await act(async () => { resolve({ automations: [], subagents: [] }); });
    expect(result.current.loading).toBe(true);

    let reject!: (error: unknown) => void;
    api.listAutomations.mockReturnValue(new Promise((_, r) => { reject = r; }));
    const late = renderHook(() => useAutomations(live({})));
    late.unmount();
    await act(async () => { reject(new Error('late')); });
    expect(late.result.current.error).toBeNull();
  });
});

describe('useUsageExplorer', () => {
  it('loads a period with progress, filters activity to the window and caches the result', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-03-15T12:00:00Z') });
    api.getUsageRollup.mockResolvedValue({ scope: 'workspace' });
    api.getIdeUsageRollup.mockResolvedValue({ scope: 'ide' });
    api.getIdeActivity.mockResolvedValue({ records: [
      { capturedAt: '2026-03-15T01:00:00Z' },
      { capturedAt: '2020-01-01T00:00:00Z' },
    ] });
    let current!: ReturnType<typeof useUsageExplorer>;
    function Probe() { current = useUsageExplorer('year', 0); return null; }
    const view = render(wrapper({ children: <Probe key="1" /> }));
    expect(current.progress).toEqual({ completed: 0, total: 3 });
    await waitFor(() => expect(current.loading).toBe(false));
    expect(current.granularity).toBe('month');
    expect(current.activity?.records).toHaveLength(1);
    expect(current.progress).toEqual({ completed: 3, total: 3 });

    api.getUsageRollup.mockReturnValue(new Promise(() => {}));
    view.rerender(wrapper({ children: <Probe key="2" /> }));
    expect(current.workspace).toEqual({ scope: 'workspace' });
    expect(current.loading).toBe(true);
  });

  it('reports failures and drops responses from an abandoned window', async () => {
    api.getUsageRollup.mockRejectedValueOnce(new Error('rollup down')).mockRejectedValueOnce('nope');
    api.getIdeUsageRollup.mockResolvedValue({});
    api.getIdeActivity.mockResolvedValue({ records: [] });
    const { result, rerender } = renderHook(({ signal }) => useUsageExplorer('day', signal), { initialProps: { signal: 0 } });
    await waitFor(() => expect(result.current.error).toBe('rollup down'));
    expect(result.current.granularity).toBe('day');
    rerender({ signal: 1 });
    await waitFor(() => expect(result.current.error).toBe('Failed to load usage'));

    let resolve!: (value: unknown) => void;
    api.getUsageRollup.mockReturnValue(new Promise((r) => { resolve = r; }));
    const late = renderHook(() => useUsageExplorer('week', 0));
    late.unmount();
    await act(async () => { resolve({}); });
    expect(late.result.current.loading).toBe(true);
    let reject!: (error: unknown) => void;
    api.getUsageRollup.mockReturnValue(new Promise((_, r) => { reject = r; }));
    const failed = renderHook(() => useUsageExplorer('month', 0));
    failed.unmount();
    await act(async () => { reject(new Error('late')); });
    expect(failed.result.current.error).toBeNull();
  });
});
