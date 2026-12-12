import { describe, expect, it, vi } from 'vitest';
import { createTerminalPermissions, type ElevatedTerminalLease, type TerminalElevation } from './terminal-permissions.js';
import type { PtyProcess, PtySpawnRequest } from './pty-contract.js';

const request: PtySpawnRequest = { sessionId: 's1', command: 'cli', args: [], env: {}, cols: 80, rows: 24 };
function harness(elevationOverrides: Partial<TerminalElevation> = {}) {
  const process = {} as PtyProcess;
  const standard = { spawn: vi.fn(() => process) };
  const elevated: ElevatedTerminalLease = { alive: true, spawn: vi.fn(() => process), dispose: vi.fn() };
  const elevation: TerminalElevation = {
    supported: true, reason: null, prepare: vi.fn(async () => elevated), ...elevationOverrides,
  };
  const restart = vi.fn(async () => {});
  const service = createTerminalPermissions({ standard, elevation, restart });
  return { service, standard, elevated, elevation, restart, process };
}

describe('terminal permissions', () => {
  it('defaults to standard, including probes, without requesting elevation', () => {
    const h = harness();
    expect(h.service.status('s1')).toEqual({
      mode: 'standard', supported: true, reason: null, switching: false, needsConsent: false,
    });
    expect(h.service.spawn(request)).toBe(h.process);
    h.service.spawn({ ...request, sessionId: undefined });
    expect(h.standard.spawn).toHaveBeenCalledTimes(2);
    expect(h.elevation.prepare).not.toHaveBeenCalled();
  });

  it('elevates only the selected session after approval, then drops elevation on explicit demotion', async () => {
    const h = harness();
    expect((await h.service.switch('s1', 'administrator')).mode).toBe('administrator');
    expect(h.restart).toHaveBeenCalledWith('s1');
    expect(h.service.spawn(request)).toBe(h.process);
    expect(h.elevated.spawn).toHaveBeenCalledWith(request);
    h.service.spawn({ ...request, sessionId: 'other' });
    expect(h.standard.spawn).toHaveBeenCalledTimes(1);
    await h.service.switch('s1', 'administrator');
    expect(h.elevation.prepare).toHaveBeenCalledTimes(1);
    expect(h.restart).toHaveBeenCalledTimes(1);
    expect((await h.service.switch('s1', 'standard')).mode).toBe('standard');
    expect(h.elevated.dispose).toHaveBeenCalledTimes(1);
    h.service.spawn(request);
    expect(h.standard.spawn).toHaveBeenCalledTimes(2);
    await h.service.switch('s1', 'standard');
    expect(h.restart).toHaveBeenCalledTimes(2);
  });

  it('does not interrupt the existing terminal on UAC cancellation, timeout, or denial', async () => {
    const h = harness({ prepare: vi.fn(async () => { throw new Error('UAC denied'); }) });
    await expect(h.service.switch('s1', 'administrator')).rejects.toThrow('UAC denied');
    expect(h.restart).not.toHaveBeenCalled();
    expect(h.service.status('s1').mode).toBe('standard');
    expect(h.service.status('s1').switching).toBe(false);
    h.service.spawn(request);
    expect(h.standard.spawn).toHaveBeenCalled();
  });

  it('fails closed on expired elevation without automatically reopening UAC or falling back to standard', async () => {
    const h = harness();
    await h.service.switch('s1', 'administrator');
    Object.defineProperty(h.elevated, 'alive', { value: false });
    expect(h.service.status('s1').needsConsent).toBe(true);
    expect(() => h.service.spawn(request)).toThrow('expired');
    expect(h.standard.spawn).not.toHaveBeenCalled();
    const replacement = { alive: true, spawn: vi.fn(() => h.process), dispose: vi.fn() };
    vi.mocked(h.elevation.prepare).mockResolvedValue(replacement);
    await h.service.switch('s1', 'administrator');
    expect(h.elevated.dispose).toHaveBeenCalled();
    expect(h.service.status('s1').needsConsent).toBe(false);
  });

  it('rejects concurrent switches while keeping the old terminal usable during UAC', async () => {
    let approve!: (lease: ElevatedTerminalLease) => void;
    const h = harness({ prepare: vi.fn(() => new Promise<ElevatedTerminalLease>((resolve) => { approve = resolve; })) });
    const pending = h.service.switch('s1', 'administrator');
    expect(h.service.status('s1').switching).toBe(true);
    h.service.spawn(request);
    expect(h.standard.spawn).toHaveBeenCalled();
    await expect(h.service.switch('s1', 'administrator')).rejects.toThrow('already in progress');
    approve(h.elevated);
    await pending;
  });

  it.each(['Unavailable', null])('rejects unsupported elevation: %s', async (reason) => {
    const h = harness({ supported: false, reason });
    await expect(h.service.switch('s1', 'administrator')).rejects.toThrow(reason ?? 'unavailable');
    expect(h.elevation.prepare).not.toHaveBeenCalled();
  });

  it('restores standard selection and disposes the new host if restart fails', async () => {
    const h = harness();
    h.restart.mockRejectedValue(new Error('restart failed'));
    await expect(h.service.switch('s1', 'administrator')).rejects.toThrow('restart failed');
    expect(h.service.status('s1').mode).toBe('standard');
    expect(h.elevated.dispose).toHaveBeenCalled();
  });

  it('restores the previous elevated selection when demotion or reapproval fails', async () => {
    const h = harness();
    await h.service.switch('s1', 'administrator');
    h.restart.mockRejectedValue(new Error('busy'));
    await expect(h.service.switch('s1', 'standard')).rejects.toThrow('busy');
    expect(h.service.status('s1').mode).toBe('administrator');
    expect(h.elevated.dispose).not.toHaveBeenCalled();
  });

  it('honors already aborted and mid-request signals without replacing a terminal', async () => {
    const cancelled = new AbortController();
    cancelled.abort();
    const h = harness();
    await expect(h.service.switch('s1', 'administrator', cancelled.signal)).rejects.toThrow();
    expect(h.elevation.prepare).not.toHaveBeenCalled();
    const active = new AbortController();
    vi.mocked(h.elevation.prepare).mockImplementation(async (signal) => {
      active.abort();
      expect(signal.aborted).toBe(true);
      return h.elevated;
    });
    await expect(h.service.switch('s1', 'administrator', active.signal)).rejects.toThrow();
    expect(h.elevated.dispose).toHaveBeenCalled();
    expect(h.restart).not.toHaveBeenCalled();
  });

  it('aborts pending requests and disposes live hosts on shutdown, blocking further launch', async () => {
    const h = harness();
    await h.service.switch('s1', 'administrator');
    let approve!: (lease: ElevatedTerminalLease) => void;
    let signal!: AbortSignal;
    vi.mocked(h.elevation.prepare).mockImplementation((value) => {
      signal = value;
      return new Promise((resolve) => { approve = resolve; });
    });
    const pending = h.service.switch('s2', 'administrator');
    h.service.dispose();
    expect(signal.aborted).toBe(true);
    expect(h.elevated.dispose).toHaveBeenCalled();
    approve(h.elevated);
    await expect(pending).rejects.toThrow();
    expect(() => h.service.spawn(request)).toThrow('shutting down');
    await expect(h.service.switch('s1', 'standard')).rejects.toThrow('shutting down');
  });
});
