import { constants } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { lowerProcessPriority } from './process-priority.js';

describe('lowerProcessPriority', () => {
  it('lowers a running process to below-normal priority and tolerates failures', () => {
    const setPriority = vi.fn();
    lowerProcessPriority(42, setPriority);
    expect(setPriority).toHaveBeenCalledWith(42, constants.priority.PRIORITY_BELOW_NORMAL);
    lowerProcessPriority(undefined, setPriority);
    expect(setPriority).toHaveBeenCalledOnce();
    expect(() => lowerProcessPriority(43, () => { throw new Error('ESRCH'); })).not.toThrow();
    expect(() => lowerProcessPriority(2_147_483_000)).not.toThrow();
  });
});
