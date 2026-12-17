import { describe, expect, it, vi } from 'vitest';
import { acquireUsageStream } from './usage-stream-source.js';

const fake = () => ({ close: vi.fn() }) as unknown as EventSource;

describe('shared usage stream', () => {
  it('opens one connection for every consumer and closes it after the last release', () => {
    const open = vi.fn(() => fake());
    const a = acquireUsageStream('/api/stream', open);
    const b = acquireUsageStream('/api/stream', open);
    expect(open).toHaveBeenCalledOnce();
    expect(b.source).toBe(a.source);
    a.release();
    a.release();
    expect(a.source.close).not.toHaveBeenCalled();
    b.release();
    expect(a.source.close).toHaveBeenCalledOnce();
    const c = acquireUsageStream('/api/stream', open);
    expect(open).toHaveBeenCalledTimes(2);
    c.release();
  });

  it('replaces the connection when the stream URL changes, without a late release closing the new one', () => {
    const open = vi.fn(() => fake());
    const old = acquireUsageStream('/a', open);
    const next = acquireUsageStream('/b', open);
    expect(old.source.close).toHaveBeenCalledOnce();
    expect(next.source).not.toBe(old.source);
    old.release();
    expect(next.source.close).not.toHaveBeenCalled();
    const again = acquireUsageStream('/b', open);
    expect(again.source).toBe(next.source);
    next.release();
    again.release();
    expect(next.source.close).toHaveBeenCalledOnce();
  });

  it('opens a real EventSource by default', () => {
    const constructed: string[] = [];
    vi.stubGlobal('EventSource', class { constructor(url: string) { constructed.push(url); } close() {} });
    const lease = acquireUsageStream('/api/default');
    expect(constructed).toEqual(['/api/default']);
    lease.release();
    vi.unstubAllGlobals();
  });
});
