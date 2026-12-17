import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearToasts, dismissToast, getToasts, MAX_VISIBLE_TOASTS, notify, removeToast, subscribeToasts,
  TOAST_DURATIONS, toastDuration,
} from './toasts.js';

afterEach(() => clearToasts());

describe('toastDuration', () => {
  it('uses per-kind defaults and lets critical or actionable errors leave after 10 seconds', () => {
    expect(toastDuration({ kind: 'success' })).toBe(3000);
    expect(toastDuration({ kind: 'info' })).toBe(4000);
    expect(toastDuration({ kind: 'warning' })).toBe(10_000);
    expect(toastDuration({ kind: 'error' })).toBe(10_000);
    expect(toastDuration({ kind: 'error', critical: true })).toBe(10_000);
    expect(toastDuration({ kind: 'error', action: { label: 'Retry', onSelect: () => {} } })).toBe(10_000);
    expect(toastDuration({ kind: 'warning', critical: true })).toBe(TOAST_DURATIONS.warning);
  });

  it('honours explicit durations with a readable minimum', () => {
    expect(toastDuration({ kind: 'info', durationMs: null })).toBeNull();
    expect(toastDuration({ kind: 'info', durationMs: 200 })).toBe(1000);
    expect(toastDuration({ kind: 'error', critical: true, durationMs: 8000 })).toBe(8000);
  });
});

describe('toast queue', () => {
  it('adds toasts oldest first with trimmed messages and notifies subscribers', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToasts(listener);
    const id = notify({ kind: 'success', title: 'Saved', message: '  ' });
    const action = { label: 'Open', onSelect: () => {} };
    notify({ kind: 'info', title: 'Cloning', message: ' repo ', action });
    expect(getToasts()).toMatchObject([
      { id, kind: 'success', title: 'Saved', message: null, durationMs: 3000, count: 1, revision: 0, leaving: false },
      { kind: 'info', message: 'repo', action },
    ]);
    expect(getToasts()[0]).not.toHaveProperty('action');
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    notify({ kind: 'info', title: 'Later' });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('merges duplicates into one toast with a count and a restarted timer', () => {
    const first = notify({ kind: 'error', title: 'Saving failed', message: 'HTTP 500' });
    const again = notify({ kind: 'error', title: 'Saving failed', message: 'HTTP 500' });
    expect(again).toBe(first);
    expect(getToasts()).toHaveLength(1);
    expect(getToasts()[0]).toMatchObject({ count: 2, revision: 1 });
    notify({ kind: 'error', title: 'Saving failed', message: 'HTTP 502', key: 'save' });
    notify({ kind: 'error', title: 'Saving failed again', message: 'HTTP 503', key: 'save' });
    expect(getToasts()).toHaveLength(2);
    expect(getToasts()[1]).toMatchObject({ title: 'Saving failed again', message: 'HTTP 503', count: 2 });
    notify({ kind: 'success', title: 'Recovered', key: 'save' });
    expect(getToasts()[1]).toMatchObject({ kind: 'success', title: 'Recovered', durationMs: 3000 });
  });

  it('starts a fresh toast once the duplicate is already leaving', () => {
    const first = notify({ kind: 'info', title: 'Same' });
    dismissToast(first);
    const second = notify({ kind: 'info', title: 'Same' });
    expect(second).not.toBe(first);
    expect(getToasts().map((toast) => toast.leaving)).toEqual([true, false]);
  });

  it('retires the oldest auto-dismissing toast to stay within the visible limit', () => {
    const sticky = notify({ kind: 'info', title: 'Cloning', durationMs: null });
    const ids = Array.from({ length: MAX_VISIBLE_TOASTS }, (_, i) => notify({ kind: 'info', title: `t${i}` }));
    const states = Object.fromEntries(getToasts().map((toast) => [toast.id, toast.leaving]));
    expect(states[sticky]).toBe(false);
    expect(states[ids[0]!]).toBe(true);
    expect(getToasts().filter((toast) => !toast.leaving)).toHaveLength(MAX_VISIBLE_TOASTS);
  });

  it('lets sticky toasts give way only when every visible toast is sticky', () => {
    const ids = Array.from({ length: MAX_VISIBLE_TOASTS + 1 }, (_, i) => notify({ kind: 'info', title: `c${i}`, durationMs: null }));
    expect(getToasts().find((toast) => toast.id === ids[0])?.leaving).toBe(true);
  });

  it('bounds retained leaving toasts when nothing removes them', () => {
    for (let i = 0; i < 40; i += 1) notify({ kind: 'info', title: `n${i}` });
    expect(getToasts().length).toBeLessThanOrEqual(MAX_VISIBLE_TOASTS * 3);
    expect(getToasts().filter((toast) => !toast.leaving).map((toast) => toast.title))
      .toEqual(['n36', 'n37', 'n38', 'n39']);
  });

  it('dismisses with an exit first, then removes; unknown and repeated calls are ignored', () => {
    const listener = vi.fn();
    subscribeToasts(listener);
    const id = notify({ kind: 'warning', title: 'Low disk' });
    dismissToast(id);
    dismissToast(id);
    dismissToast('missing');
    expect(getToasts()[0]?.leaving).toBe(true);
    removeToast(id);
    removeToast(id);
    expect(getToasts()).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(3);
    clearToasts();
    expect(listener).toHaveBeenCalledTimes(3);
  });
});
