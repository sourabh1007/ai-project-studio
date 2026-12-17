import { describe, expect, it, vi } from 'vitest';
import { CURSOR_MAX_HIDDEN_MS, CURSOR_SETTLE_MS, CURSOR_SETTLED_SHOW, createCursorSettleGate } from './terminal-cursor.js';

function fixture() {
  vi.useFakeTimers();
  const show = vi.fn();
  const gate = createCursorSettleGate({
    schedule: (callback, delay) => window.setTimeout(callback, delay) as unknown as number,
    cancel: (id) => window.clearTimeout(id),
    show,
  });
  return { gate, show };
}

describe('cursor settle gate', () => {
  it('never keeps the caret hidden longer than the cap while repaints keep coming', () => {
    const { gate, show } = fixture();
    const frame = () => { gate.mode([25], false); gate.mode([25], true); };
    frame();
    for (let elapsed = 40; elapsed < CURSOR_MAX_HIDDEN_MS; elapsed += 40) {
      vi.advanceTimersByTime(40);
      frame();
    }
    expect(show).not.toHaveBeenCalled();
    vi.advanceTimersByTime(CURSOR_MAX_HIDDEN_MS);
    expect(show).toHaveBeenCalledTimes(1);
    frame();
    vi.advanceTimersByTime(CURSOR_SETTLE_MS - 1);
    expect(show).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('starts a fresh wait after an old one and when its own marker shows the caret', () => {
    vi.useFakeTimers();
    const show = vi.fn();
    let clock = 0;
    const gate = createCursorSettleGate({
      now: () => clock,
      schedule: (callback, delay) => window.setTimeout(callback, delay) as unknown as number,
      cancel: (id) => window.clearTimeout(id),
      show,
    });
    gate.mode([25], true);
    gate.mode([25], false);
    clock = CURSOR_MAX_HIDDEN_MS * 5;
    gate.mode([25], true);
    vi.advanceTimersByTime(CURSOR_SETTLE_MS - 1);
    expect(show).not.toHaveBeenCalled();
    expect(gate.mode([25, 25], true)).toBe(false);
    gate.mode([25], true);
    vi.advanceTimersByTime(CURSOR_SETTLE_MS);
    expect(show).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
  it('hides immediately but shows only after repaints pause', () => {
    const { gate, show } = fixture();
    expect(gate.mode([25], false)).toBe(false);
    expect(gate.mode([25], true)).toBe(true);
    vi.advanceTimersByTime(CURSOR_SETTLE_MS - 1);
    expect(gate.mode([25], false)).toBe(false);
    expect(gate.mode([25], true)).toBe(true);
    vi.advanceTimersByTime(CURSOR_SETTLE_MS - 1);
    expect(show).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(show).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it('cancels a pending show when the CLI hides the caret again', () => {
    const { gate, show } = fixture();
    gate.mode([25], true);
    gate.mode([25], false);
    vi.advanceTimersByTime(CURSOR_SETTLE_MS * 2);
    expect(show).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('passes through other modes, its own marker and compound sequences', () => {
    const { gate, show } = fixture();
    expect(gate.mode([1049], true)).toBe(false);
    expect(gate.mode([2004], false)).toBe(false);
    expect(CURSOR_SETTLED_SHOW).toBe('\x1b[?25;25h');
    gate.mode([25], true);
    expect(gate.mode([25, 25], true)).toBe(false);
    vi.advanceTimersByTime(CURSOR_SETTLE_MS);
    expect(show).toHaveBeenCalledOnce();
    gate.mode([25], true);
    expect(gate.mode([[1049], 25], true)).toBe(false);
    expect(gate.mode([1049, 25], false)).toBe(false);
    vi.advanceTimersByTime(CURSOR_SETTLE_MS);
    expect(show).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it('keeps the caret steady on its resting row and defers it only on other rows', () => {
    vi.useFakeTimers();
    const show = vi.fn();
    let row: number | undefined = 20;
    const gate = createCursorSettleGate({
      row: () => row,
      schedule: (callback, delay) => window.setTimeout(callback, delay) as unknown as number,
      cancel: (id) => window.clearTimeout(id),
      show,
    });
    // Nothing has settled yet: the first show waits, then settles on row 20.
    expect(gate.mode([25], true)).toBe(true);
    vi.advanceTimersByTime(CURSOR_SETTLE_MS);
    expect(show).toHaveBeenCalledOnce();
    // Repaint/typing frames returning to the input row show immediately.
    for (let frame = 0; frame < 5; frame++) {
      expect(gate.mode([25], false)).toBe(false);
      expect(gate.mode([25], true)).toBe(false);
    }
    // A frame parked on the spinner row is held back, and cancelled by the return.
    row = 3;
    gate.mode([25], false);
    expect(gate.mode([25], true)).toBe(true);
    row = 20;
    gate.mode([25], false);
    expect(gate.mode([25], true)).toBe(false);
    vi.advanceTimersByTime(CURSOR_SETTLE_MS * 2);
    expect(show).toHaveBeenCalledOnce();
    // A genuine move to another row settles there after the pause.
    row = 21;
    expect(gate.mode([25], true)).toBe(true);
    vi.advanceTimersByTime(CURSOR_SETTLE_MS);
    expect(show).toHaveBeenCalledTimes(2);
    expect(gate.mode([25], true)).toBe(false);
    // An unknown position falls back to deferring.
    row = Number.NaN;
    expect(gate.mode([25], true)).toBe(true);
    gate.dispose();
    vi.useRealTimers();
  });

  it('drops a pending show on dispose and honours a custom delay', () => {
    vi.useFakeTimers();
    const show = vi.fn();
    const gate = createCursorSettleGate({
      settleMs: 10,
      schedule: (callback, delay) => window.setTimeout(callback, delay) as unknown as number,
      cancel: (id) => window.clearTimeout(id),
      show,
    });
    gate.mode([25], true);
    vi.advanceTimersByTime(10);
    expect(show).toHaveBeenCalledOnce();
    gate.mode([25], true);
    gate.dispose();
    gate.dispose();
    vi.advanceTimersByTime(20);
    expect(show).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
});
