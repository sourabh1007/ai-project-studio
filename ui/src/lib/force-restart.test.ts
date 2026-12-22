import { afterEach, describe, expect, it, vi } from 'vitest';
import { forceRestartCommands, requestForceRestart } from './force-restart.js';

afterEach(() => {
  delete (globalThis as { desktop?: unknown }).desktop;
});

describe('force restart', () => {
  it('reports success only when the shell confirms it', async () => {
    expect(await requestForceRestart({ forceRestart: vi.fn().mockResolvedValue(true) })).toBe(true);
    expect(await requestForceRestart({ forceRestart: vi.fn().mockResolvedValue(false) })).toBe(false);
    expect(await requestForceRestart({ forceRestart: vi.fn().mockRejectedValue(new Error('ipc')) })).toBe(false);
    expect(await requestForceRestart({})).toBe(false);
    expect(await requestForceRestart()).toBe(false);
  });

  it('adds a palette command only inside a shell that supports it', () => {
    expect(forceRestartCommands()).toEqual([]);
    expect(forceRestartCommands({ relaunch: vi.fn() })).toEqual([]);
    const forceRestart = vi.fn().mockResolvedValue(true);
    (globalThis as { desktop?: unknown }).desktop = { forceRestart };
    const [command] = forceRestartCommands();
    expect(command).toMatchObject({ id: 'force-restart', title: 'Force Restart App', section: 'Help' });
    command.run();
    expect(forceRestart).toHaveBeenCalledTimes(1);
  });
});
