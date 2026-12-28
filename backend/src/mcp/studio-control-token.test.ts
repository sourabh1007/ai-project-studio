import { describe, expect, it, vi } from 'vitest';
import { loadStudioControlToken } from './studio-control-token.js';

const saved = '0b354532-da4f-4cd3-b457-eb8d339159af';
const fresh = 'ea271d17-0000-4000-8000-000000000001';

function deps(read: () => string | null) {
  return { read: vi.fn(read), write: vi.fn(), generate: vi.fn(() => fresh), warn: vi.fn() };
}

describe('loadStudioControlToken', () => {
  it('reuses the saved token across launches', () => {
    const d = deps(() => `${saved}\n`);
    expect(loadStudioControlToken(d)).toBe(saved);
    expect(d.write).not.toHaveBeenCalled();
  });

  it.each<[string, () => string | null]>([
    ['missing', () => null],
    ['malformed', () => 'not-a-token'],
    ['unreadable', () => { throw new Error('EACCES'); }],
  ])('creates and saves a new token when the saved one is %s', (_label, read) => {
    const d = deps(read);
    expect(loadStudioControlToken(d)).toBe(fresh);
    expect(d.write).toHaveBeenCalledWith(fresh);
    expect(d.warn).not.toHaveBeenCalled();
  });

  it('still returns a per-launch token when it cannot be saved', () => {
    const d = deps(() => null);
    d.write.mockImplementation(() => { throw new Error('EROFS'); });
    expect(loadStudioControlToken(d)).toBe(fresh);
    expect(d.warn).toHaveBeenCalledWith(expect.stringContaining('could not be saved'));
  });
});
