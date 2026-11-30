import { Terminal } from '@xterm/xterm';
import { describe, expect, it, vi } from 'vitest';
import { resizeWithoutReflow } from './terminal-reflow.js';

const WIDE = 40;
const NARROW = 28;
// A CLI row: text, a right-aligned timestamp and a right-edge bar in the last column.
const row = (index: number) => `entry ${index}`.padEnd(WIDE - 7) + ' 06:50▕';

async function drawn(rows: number): Promise<Terminal> {
  const term = new Terminal({ cols: WIDE, rows: 4, scrollback: 100, allowProposedApi: true });
  const text = Array.from({ length: rows }, (_, index) => row(index)).join('\r\n');
  await new Promise<void>((resolve) => term.write(text, resolve));
  return term;
}

const line = (term: Terminal, y: number) => term.buffer.active.getLine(y)!.translateToString(true);
const lines = (term: Terminal) => Array.from({ length: term.buffer.active.length }, (_, y) => line(term, y));

describe('resizeWithoutReflow', () => {
  it('control: default reflow splits fixed-width rows so the bar lands mid-console', async () => {
    const term = await drawn(8);
    term.resize(NARROW, 4);
    expect(lines(term).some((text) => text.trimStart().startsWith('06:50') || text.trim() === '▕')).toBe(true);
    term.dispose();
  });

  it('keeps scrollback rows intact through a narrow-then-wide round trip', async () => {
    const term = await drawn(8);
    const before = lines(term);
    resizeWithoutReflow(term, () => term.resize(NARROW, 4));
    expect(term.cols).toBe(NARROW);
    expect(term.buffer.active.length).toBe(before.length);
    const scrollback = term.buffer.active.baseY;
    expect(lines(term).slice(0, scrollback)).toEqual(before.slice(0, scrollback));
    for (let y = scrollback; y < term.buffer.active.length; y += 1) {
      expect(line(term, y)).toBe(before[y].slice(0, NARROW));
    }
    resizeWithoutReflow(term, () => term.resize(WIDE, 4));
    expect(lines(term).slice(0, scrollback)).toEqual(before.slice(0, scrollback));
    expect(lines(term).every((text) => !text.includes('▕') || text.endsWith('06:50▕'))).toBe(true);
    term.dispose();
  });

  it('never joins full-width rows when the console widens', async () => {
    const term = await drawn(8);
    const before = lines(term);
    resizeWithoutReflow(term, () => term.resize(WIDE + 20, 4));
    expect(lines(term)).toEqual(before);
    term.dispose();
  });

  it('still disables reflow after a terminal reset replaces the buffers', async () => {
    const term = await drawn(2);
    term.reset();
    await new Promise<void>((resolve) => term.write(Array.from({ length: 8 }, (_, index) => row(index)).join('\r\n'), resolve));
    const before = lines(term);
    resizeWithoutReflow(term, () => term.resize(NARROW, 4));
    expect(lines(term).slice(0, term.buffer.active.baseY)).toEqual(before.slice(0, term.buffer.active.baseY));
    term.dispose();
  });

  it('falls back to a plain resize when xterm internals are unavailable', () => {
    const resize = vi.fn();
    resizeWithoutReflow({} as Terminal, resize);
    resizeWithoutReflow({ _core: { _bufferService: { buffers: { normal: {}, alt: {} } } } } as unknown as Terminal, resize);
    expect(resize).toHaveBeenCalledTimes(2);
  });
});
