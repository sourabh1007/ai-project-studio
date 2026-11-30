import { describe, expect, it } from 'vitest';
import { clearControlRow, findPromptRow } from './terminal-prompt-anchor.js';

describe('findPromptRow', () => {
  it('finds the lowest Copilot or Claude input line', () => {
    expect(findPromptRow([' ❯ earlier prompt echo', 'output', '─────', '❯ ', '─────', ' Interactive'])).toBe(3);
    expect(findPromptRow(['╭────╮', '│ > draft text │', '╰────╯'])).toBe(1);
    expect(findPromptRow(['output', '>'])).toBe(1);
  });

  it('ignores quoted output and returns null without an input line', () => {
    expect(findPromptRow(['a > b', '>> nested quote', 'plain'])).toBeNull();
    expect(findPromptRow([])).toBeNull();
  });
});

describe('clearControlRow', () => {
  const rule = '─'.repeat(20);
  const at = (x: number, y: number) => ({ x, y });

  it('stays on the input line while text and caret leave its columns free', () => {
    expect(clearControlRow(['out', rule, '❯ short', rule], 20, 3, at(7, 2))).toBe(2);
    expect(clearControlRow(['output only'], 20, 3, at(0, 0))).toBe(0);
  });

  it('moves to the rule line when typed text or the caret reaches it', () => {
    const long = `❯ ${'x'.repeat(17)}`;
    expect(clearControlRow(['out', rule, long, rule], 20, 3, at(19, 2))).toBe(1);
    expect(clearControlRow(['out', rule, '❯ hi', rule], 20, 3, at(18, 2))).toBe(1);
    expect(clearControlRow(['out', 'text', long, rule], 20, 3, at(0, 0))).toBe(3);
  });

  it('hides when no nearby line is free', () => {
    const long = `❯ ${'x'.repeat(17)}`;
    expect(clearControlRow(['text', long, 'more'], 20, 3, at(0, 0))).toBeNull();
    expect(clearControlRow([long], 20, 3, at(0, 0))).toBeNull();
    expect(clearControlRow([rule, long], 20, 3, at(18, 0))).toBeNull();
  });
});
