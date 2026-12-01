import { describe, expect, it } from 'vitest';
import { promptForScope } from './planner-summary-prompt.js';

const guidance = { day: 'D', month: 'M', year: 'Y' };

describe('promptForScope', () => {
  it('swaps an empty or untouched default for the new scope default', () => {
    expect(promptForScope('', guidance, 'day', 'month')).toBe('M');
    expect(promptForScope('  ', guidance, 'day', 'year')).toBe('Y');
    expect(promptForScope('D', guidance, 'day', 'year')).toBe('Y');
  });

  it('keeps edited text and waits for the defaults to load', () => {
    expect(promptForScope('D, plus risks', guidance, 'day', 'month')).toBe('D, plus risks');
    expect(promptForScope('', null, 'day', 'month')).toBe('');
  });
});