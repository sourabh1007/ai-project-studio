import { afterEach, describe, expect, it, vi } from 'vitest';
import { startVisibleInterval } from './visible-interval.js';

afterEach(() => vi.useRealTimers());

function fakeDocument() {
  const listeners = new Set<() => void>();
  return {
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener: vi.fn((_type: string, listener: () => void) => listeners.add(listener)),
    removeEventListener: vi.fn((_type: string, listener: () => void) => listeners.delete(listener)),
    fire: () => { for (const listener of listeners) listener(); },
    listeners,
  };
}

describe('startVisibleInterval', () => {
  it('ticks while visible, pauses while hidden and catches up once on return', () => {
    vi.useFakeTimers();
    const doc = fakeDocument();
    const tick = vi.fn();
    const stop = startVisibleInterval(tick, 1_000, doc as never);
    vi.advanceTimersByTime(1_000);
    expect(tick).toHaveBeenCalledTimes(1);
    doc.visibilityState = 'hidden';
    vi.advanceTimersByTime(5_000);
    doc.fire();
    expect(tick).toHaveBeenCalledTimes(1);
    doc.visibilityState = 'visible';
    doc.fire();
    expect(tick).toHaveBeenCalledTimes(2);
    doc.fire();
    expect(tick).toHaveBeenCalledTimes(2);
    stop();
    vi.advanceTimersByTime(5_000);
    expect(tick).toHaveBeenCalledTimes(2);
    expect(doc.listeners.size).toBe(0);
  });

  it('uses the real document by default and clamps intervals to the minimum', () => {
    vi.useFakeTimers();
    const tick = vi.fn();
    const stop = startVisibleInterval(tick, 500);
    vi.advanceTimersByTime(500);
    expect(tick).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(tick).toHaveBeenCalledOnce();
    stop();
  });
});
