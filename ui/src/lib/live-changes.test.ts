import { describe, expect, it } from 'vitest';
import { changedKeys } from './live-changes.js';

describe('changedKeys', () => {
  it('highlights nothing on the first snapshot', () => {
    expect(changedKeys(null, new Map([['a', '1']]))).toEqual([]);
  });

  it('returns added and changed keys, ignoring unchanged and removed ones', () => {
    const previous = new Map([['a', '1'], ['b', '1'], ['gone', '1']]);
    expect(changedKeys(previous, new Map([['a', '1'], ['b', '2'], ['new', '1']]))).toEqual(['b', 'new']);
  });
});
