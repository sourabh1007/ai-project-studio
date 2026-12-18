import { describe, expect, it, vi } from 'vitest';
import { createMcpInspectionGate, mcpSpecKey } from './mcp-inspection-gate.js';
import type { McpToolInspection, McpToolInspector } from './mcp-contract.js';
import { createProcessAdmission, ProcessAdmissionError } from '../kernel/process-admission.js';

const ok: McpToolInspection = { status: 'ok', message: null, output: [], tools: [{ name: 't', description: null }] };

function deferredInner() {
  const resolvers: Array<(value: McpToolInspection) => void> = [];
  const signals: Array<AbortSignal | undefined> = [];
  const inner: McpToolInspector = {
    inspect: vi.fn((input) => {
      signals.push(input.signal);
      return new Promise<McpToolInspection>((resolve) => { resolvers.push(resolve); });
    }),
  };
  return { inner, resolvers, signals };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const input = (spec: Record<string, unknown>, extra: Partial<Parameters<McpToolInspector['inspect']>[0]> = {}) =>
  ({ serverName: 's', spec, timeoutMs: 1000, ...extra });

describe('mcpSpecKey', () => {
  it('is stable across key order and hides values', () => {
    const a = mcpSpecKey({ command: 'x', env: { B: 'secret', A: '1' }, args: ['a'] });
    expect(a).toBe(mcpSpecKey({ args: ['a'], env: { A: '1', B: 'secret' }, command: 'x' }));
    expect(a).not.toContain('secret');
    expect(a).not.toBe(mcpSpecKey({ command: 'x', env: { A: '1', B: 'other' }, args: ['a'] }));
  });
});

describe('createMcpInspectionGate', () => {
  it('fails fast with a capacity message when no process slot frees within the inspection budget', async () => {
    vi.useFakeTimers();
    try {
      const admission = createProcessAdmission({ maxProcesses: 1, maxWarmProcesses: 0, maxQueued: 5 });
      const held = await admission.acquireCold();
      const { inner } = deferredInner();
      const gate = createMcpInspectionGate({ inner, admission, cacheTtlMs: 0 });
      const result = gate.inspect(input({ command: 'slow' }));
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(result).resolves.toMatchObject({ status: 'failed', message: expect.stringContaining('No AI process slot') });
      expect(inner.inspect).not.toHaveBeenCalled();
      held.release();
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts a fresh inspection for a caller arriving after every subscriber cancelled', async () => {
    const admission = createProcessAdmission({ maxProcesses: 4, maxWarmProcesses: 0, maxQueued: 5 });
    const { inner, resolvers } = deferredInner();
    const gate = createMcpInspectionGate({ inner, admission, cacheTtlMs: 0 });
    const controller = new AbortController();
    const cancelled = gate.inspect(input({ command: 'x' }, { signal: controller.signal }));
    await flush();
    controller.abort();
    await expect(cancelled).resolves.toMatchObject({ message: 'MCP inspection was cancelled' });
    const fresh = gate.inspect(input({ command: 'x' }));
    await flush();
    expect(inner.inspect).toHaveBeenCalledTimes(2);
    resolvers[1](ok);
    await expect(fresh).resolves.toEqual(ok);
    resolvers[0](ok);
    await flush();
  });

  it('admits inspections through the shared process cap and releases on completion', async () => {
    const admission = createProcessAdmission({ maxProcesses: 1, maxWarmProcesses: 0, maxQueued: 5 });
    const { inner, resolvers } = deferredInner();
    const gate = createMcpInspectionGate({ inner, admission, cacheTtlMs: 0 });
    const first = gate.inspect(input({ command: 'a' }));
    const second = gate.inspect(input({ command: 'b' }));
    await flush();
    expect(inner.inspect).toHaveBeenCalledTimes(1);
    expect(admission.stats().queued).toBe(1);
    resolvers[0](ok);
    await expect(first).resolves.toEqual(ok);
    await flush();
    expect(inner.inspect).toHaveBeenCalledTimes(2);
    resolvers[1]({ ...ok, status: 'failed' });
    await expect(second).resolves.toMatchObject({ status: 'failed' });
    expect(admission.stats().processes).toBe(0);
  });

  it('shares one process for identical specs and caches successes within the TTL', async () => {
    let clock = 0;
    const admission = createProcessAdmission({ maxProcesses: 4, maxWarmProcesses: 0, maxQueued: 5 });
    const { inner, resolvers } = deferredInner();
    const gate = createMcpInspectionGate({ inner, admission, cacheTtlMs: 100, now: () => clock });
    const a = gate.inspect(input({ command: 'x', args: ['1'] }));
    const b = gate.inspect(input({ args: ['1'], command: 'x' }));
    await flush();
    expect(inner.inspect).toHaveBeenCalledTimes(1);
    resolvers[0](ok);
    await expect(a).resolves.toEqual(ok);
    await expect(b).resolves.toEqual(ok);
    await expect(gate.inspect(input({ command: 'x', args: ['1'] }))).resolves.toEqual(ok);
    expect(inner.inspect).toHaveBeenCalledTimes(1);
    clock = 100;
    const expired = gate.inspect(input({ command: 'x', args: ['1'] }));
    await flush();
    expect(inner.inspect).toHaveBeenCalledTimes(2);
    resolvers[1]({ ...ok, status: 'failed' });
    await expired;
    clock = 101;
    // Failures are never cached.
    void gate.inspect(input({ command: 'x', args: ['1'] }));
    await flush();
    expect(inner.inspect).toHaveBeenCalledTimes(3);
    resolvers[2](ok);
  });

  it('bounds the cache and does not cache interrupted or unconfirmed results', async () => {
    const admission = createProcessAdmission({ maxProcesses: 4, maxWarmProcesses: 0, maxQueued: 5 });
    const { inner, resolvers } = deferredInner();
    const gate = createMcpInspectionGate({ inner, admission, cacheTtlMs: 1000, maxCacheEntries: 1 });
    const run = async (spec: Record<string, unknown>, result: McpToolInspection) => {
      const pending = gate.inspect(input(spec));
      await flush();
      resolvers[resolvers.length - 1](result);
      return pending;
    };
    await run({ command: 'a' }, ok);
    await run({ command: 'b' }, ok);
    await run({ command: 'a' }, { ...ok, authenticationInterrupted: true });
    await run({ command: 'a' }, { ...ok, cleanupUnconfirmed: true });
    expect(inner.inspect).toHaveBeenCalledTimes(4);
    await gate.inspect(input({ command: 'b' }));
    expect(inner.inspect).toHaveBeenCalledTimes(4);
    // The unconfirmed cleanup keeps its process slot reserved.
    expect(admission.stats().processes).toBe(1);
  });

  it('invalidates the cache and in-flight sharing on configuration change', async () => {
    const admission = createProcessAdmission({ maxProcesses: 4, maxWarmProcesses: 0, maxQueued: 5 });
    const { inner, resolvers } = deferredInner();
    const innerInvalidate = vi.fn();
    const gate = createMcpInspectionGate({ inner: { ...inner, invalidate: innerInvalidate }, admission, cacheTtlMs: 1000 });
    const first = gate.inspect(input({ command: 'a' }));
    await flush();
    gate.invalidate();
    expect(innerInvalidate).toHaveBeenCalled();
    const second = gate.inspect(input({ command: 'a' }));
    await flush();
    expect(inner.inspect).toHaveBeenCalledTimes(2);
    resolvers[0](ok);
    resolvers[1](ok);
    await Promise.all([first, second]);
    // The pre-change result was not cached; the post-change one was.
    await gate.inspect(input({ command: 'a' }));
    expect(inner.inspect).toHaveBeenCalledTimes(2);
    gate.invalidate();
    const createGate = createMcpInspectionGate({ inner, admission, cacheTtlMs: 1000 });
    expect(() => createGate.invalidate()).not.toThrow();
  });

  it('aborts the shared process only after every subscriber cancels', async () => {
    const admission = createProcessAdmission({ maxProcesses: 4, maxWarmProcesses: 0, maxQueued: 5 });
    const { inner, resolvers, signals } = deferredInner();
    const gate = createMcpInspectionGate({ inner, admission, cacheTtlMs: 0 });
    const one = new AbortController();
    const two = new AbortController();
    const a = gate.inspect(input({ command: 'a' }, { signal: one.signal }));
    const b = gate.inspect(input({ command: 'a' }, { signal: two.signal }));
    await flush();
    one.abort();
    await expect(a).resolves.toMatchObject({ message: 'MCP inspection was cancelled' });
    expect(signals[0]?.aborted).toBe(false);
    two.abort();
    await expect(b).resolves.toMatchObject({ message: 'MCP inspection was cancelled' });
    expect(signals[0]?.aborted).toBe(true);
    resolvers[0](ok);
    const aborted = new AbortController();
    aborted.abort();
    await expect(gate.inspect(input({ command: 'z' }, { signal: aborted.signal }))).resolves.toMatchObject({ status: 'failed' });
    const three = new AbortController();
    const c = gate.inspect(input({ command: 'c' }, { signal: three.signal }));
    await flush();
    resolvers[resolvers.length - 1](ok);
    await expect(c).resolves.toEqual(ok);
  });

  it('propagates inspector and admission failures and releases the permit', async () => {
    const admission = createProcessAdmission({ maxProcesses: 1, maxWarmProcesses: 0, maxQueued: 0 });
    const inner: McpToolInspector = { inspect: vi.fn().mockRejectedValueOnce(new Error('boom')).mockRejectedValueOnce(new Error('boom')).mockResolvedValue(ok) };
    const gate = createMcpInspectionGate({ inner, admission, cacheTtlMs: 0 });
    const signal = new AbortController().signal;
    await expect(gate.inspect(input({ command: 'a' }, { signal }))).rejects.toThrow('boom');
    await expect(gate.inspect(input({ command: 'a' }))).rejects.toThrow('boom');
    expect(admission.stats().processes).toBe(0);
    const held = await admission.acquireCold();
    await expect(gate.inspect(input({ command: 'b' }))).rejects.toBeInstanceOf(ProcessAdmissionError);
    held.release();
  });

  it('admits interactive authentication inspections without sharing or caching', async () => {
    const admission = createProcessAdmission({ maxProcesses: 1, maxWarmProcesses: 0, maxQueued: 1 });
    const inner: McpToolInspector = { inspect: vi.fn().mockResolvedValue(ok) };
    const gate = createMcpInspectionGate({ inner, admission, cacheTtlMs: 1000 });
    const onProgress = vi.fn();
    await gate.inspect(input({ command: 'a' }, { onProgress }));
    await gate.inspect(input({ command: 'a' }, { onProgress }));
    expect(inner.inspect).toHaveBeenCalledTimes(2);
    const held = await admission.acquireCold();
    const controller = new AbortController();
    const waiting = gate.inspect(input({ command: 'a' }, { onProgress, signal: controller.signal }));
    controller.abort();
    await expect(waiting).resolves.toMatchObject({ message: 'MCP inspection was cancelled' });
    held.release();
  });
});
