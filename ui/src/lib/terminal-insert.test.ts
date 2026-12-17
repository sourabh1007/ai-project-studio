import { describe, expect, it, vi } from 'vitest';
import { onTerminalInsert, requestTerminalInsert } from './terminal-insert.js';

describe('terminal insert channel', () => {
  it('delivers text only to the console of the matching session and reports acceptance', () => {
    const accept = vi.fn(() => true);
    const stop = onTerminalInsert('s1', accept);
    expect(requestTerminalInsert('s2', 'nope')).toBe(false);
    expect(accept).not.toHaveBeenCalled();
    expect(requestTerminalInsert('s1', 'ask about retries')).toBe(true);
    expect(accept).toHaveBeenCalledWith('ask about retries');
    stop();
    expect(requestTerminalInsert('s1', 'gone')).toBe(false);
  });

  it('reports false when the console refuses (not ready) or no console is mounted', () => {
    const target = new EventTarget();
    const stop = onTerminalInsert('s1', () => false, target);
    target.dispatchEvent(new CustomEvent('cw:terminal-insert'));
    expect(requestTerminalInsert('s1', 'x', target)).toBe(false);
    stop();
  });
});
