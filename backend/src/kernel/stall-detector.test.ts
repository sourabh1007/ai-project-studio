import { describe, expect, it, vi } from 'vitest';
import { createStallDetector } from './stall-detector.js';

describe('stall detector', () => {
  it('reports only ticks that ran later than the threshold', () => {
    let now = 1000;
    const onStall = vi.fn();
    const detector = createStallDetector({ now: () => now, intervalMs: 500, thresholdMs: 2000, onStall });
    now += 500;
    detector.tick();
    now += 2400;
    detector.tick();
    expect(onStall).not.toHaveBeenCalled();
    now += 6500;
    detector.tick();
    expect(onStall).toHaveBeenCalledWith({ blockedMs: 6000, endedAt: now });
    now += 500;
    detector.tick();
    expect(onStall).toHaveBeenCalledOnce();
  });
});
