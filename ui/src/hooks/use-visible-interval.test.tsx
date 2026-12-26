import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { PageVisibility } from '../app/page-cache.js';
import { useVisibleInterval } from './use-visible-interval.js';

afterEach(() => vi.useRealTimers());

function setup(initial: { active: boolean; ms: number | null }) {
  const tick = vi.fn();
  let active = initial.active;
  const wrapper = ({ children }: { children: ReactNode }) =>
    <PageVisibility.Provider value={active}>{children}</PageVisibility.Provider>;
  const view = renderHook(({ ms }: { ms: number | null }) => useVisibleInterval(tick, ms), { wrapper, initialProps: { ms: initial.ms } });
  return {
    tick,
    show(next: boolean, ms: number | null = initial.ms) { active = next; view.rerender({ ms }); },
    setMs(ms: number | null) { view.rerender({ ms }); },
    view,
  };
}

describe('useVisibleInterval', () => {
  it('stops polling while its kept-alive view is hidden and catches up once on re-show', () => {
    vi.useFakeTimers();
    const harness = setup({ active: true, ms: 3_000 });
    act(() => { vi.advanceTimersByTime(3_000); });
    expect(harness.tick).toHaveBeenCalledTimes(1);
    harness.show(false);
    // Ten intervals hidden: startVisibleInterval alone ticked ten times here.
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(harness.tick).toHaveBeenCalledTimes(1);
    harness.show(true);
    expect(harness.tick).toHaveBeenCalledTimes(2);
    act(() => { vi.advanceTimersByTime(3_000); });
    expect(harness.tick).toHaveBeenCalledTimes(3);
    harness.view.unmount();
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(harness.tick).toHaveBeenCalledTimes(3);
  });

  it('does not tick on a quick re-show while the last tick is still fresh', () => {
    vi.useFakeTimers();
    const harness = setup({ active: true, ms: 10_000 });
    harness.show(false);
    act(() => { vi.advanceTimersByTime(2_000); });
    harness.show(true);
    expect(harness.tick).not.toHaveBeenCalled();
  });

  it('is disabled by a falsy interval, restarts fresh when re-enabled and clamps tiny intervals', () => {
    vi.useFakeTimers();
    const harness = setup({ active: true, ms: null });
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(harness.tick).not.toHaveBeenCalled();
    harness.setMs(10);
    expect(harness.tick).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(999); });
    expect(harness.tick).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(harness.tick).toHaveBeenCalledTimes(1);
  });

  it('keeps polling outside any view', () => {
    vi.useFakeTimers();
    const tick = vi.fn();
    renderHook(() => useVisibleInterval(tick, 1_000));
    act(() => { vi.advanceTimersByTime(2_000); });
    expect(tick).toHaveBeenCalledTimes(2);
  });
});
