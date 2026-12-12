import { describe, expect, it } from 'vitest';
import {
  attemptLine, capacityPaths, cliLoginCommand, compactNumber, healthNeedsAttention, healthTransition, ringLayout,
  serviceHue, serviceName, usageBars, usageValue,
} from './metasession-view.js';
import type { MetaHealth, MetaServiceUsage } from './types.js';

const service = (name: string, turns: number, extra: Partial<MetaServiceUsage> = {}): MetaServiceUsage => ({
  service: name, turns, failed: 0, running: 0, warm: turns, cold: 0, inputTokens: turns * 10, outputTokens: turns,
  credits: turns / 2, avgDurationMs: null, ...extra,
});

describe('metasession view helpers', () => {
  it('names the CLI login command per provider', () => {
    expect(cliLoginCommand('agency')).toBe('agency copilot');
    expect(cliLoginCommand('copilot')).toBe('copilot');
    expect(cliLoginCommand(undefined)).toBe('copilot');
  });

  it('flags only transitions worth telling the user about', () => {
    expect(healthTransition('healthy', 'needs-action')).toBe('needs-action');
    expect(healthTransition(undefined, 'needs-action')).toBe('needs-action');
    expect(healthTransition('needs-action', 'needs-action')).toBeNull();
    expect(healthTransition('needs-action', 'healthy')).toBe('recovered');
    expect(healthTransition('recovering', 'healthy')).toBe('recovered');
    expect(healthTransition('degraded', 'healthy')).toBeNull();
    expect(healthTransition('healthy', undefined)).toBeNull();
  });

  it('names services like the backend and colours them stably', () => {
    expect(serviceName('x', 'Review board · security')).toBe('Review board');
    expect(serviceName('pr-review_summary', undefined)).toBe('Pr review summary');
    expect(serviceName('general', '  ')).toBe('General');
    expect(serviceName(undefined, undefined)).toBe('General');
    expect(serviceHue('Review board')).toBe(serviceHue('Review board'));
    expect(serviceHue('Review board')).not.toBe(serviceHue('PR review'));
    expect(serviceHue('x')).toBeGreaterThanOrEqual(0);
    expect(serviceHue('x')).toBeLessThan(360);
  });

  it('lays nodes out clockwise from the top', () => {
    expect(ringLayout(4, 10, 50, 50)).toEqual([{ x: 50, y: 40 }, { x: 60, y: 50 }, { x: 50, y: 60 }, { x: 40, y: 50 }]);
    expect(ringLayout(0, 10, 0, 0)).toEqual([]);
  });

  it('stacks capacity bands and draws the queue, treating gaps as zero', () => {
    expect(capacityPaths([], 100, 50)).toEqual({ busy: '', idle: '', warming: '', queued: '', max: 0 });
    const paths = capacityPaths([
      { at: 0, provider: 'p', model: null, busy: 1, idle: 1, warming: 0, processes: 2, queued: 0 },
      { at: 1, provider: 'p', model: null, busy: null, idle: 2, warming: 2, processes: null, queued: 5 },
    ], 100, 50);
    expect(paths.max).toBe(5);
    expect(paths.busy).toBe('M0,40 L100,50 L100,50 L0,50 Z');
    expect(paths.idle).toBe('M0,30 L100,30 L100,50 L0,40 Z');
    expect(paths.warming).toBe('M0,30 L100,10 L100,30 L0,30 Z');
    expect(paths.queued).toBe('M0,50 L100,0');
    expect(capacityPaths([
      { at: 0, provider: 'p', model: null, busy: null, idle: null, warming: null, processes: null, queued: null },
      { at: 1, provider: 'p', model: null, busy: null, idle: null, warming: null, processes: null, queued: null },
    ], 10, 10).max).toBe(1);
  });

  it('measures usage by turns, tokens or credits with a visible minimum bar', () => {
    const services = [service('A', 10), service('B', 1), service('C', 0)];
    expect(usageValue(services[0]!, 'tokens')).toBe(110);
    expect(usageValue(services[0]!, 'credits')).toBe(5);
    expect(usageBars(services, 'turns').map((bar) => bar.percent)).toEqual([100, 10, 2]);
    expect(usageBars([service('Z', 0)], 'turns')[0]!.percent).toBe(0);
    expect(usageBars([], 'credits')).toEqual([]);
  });

  it('formats compact numbers', () => {
    expect([0.5, 950, 1234, 3_456_789].map(compactNumber)).toEqual(['0.5', '950', '1.2k', '3.5M']);
  });

  it('describes attempts and attention', () => {
    expect(attemptLine({ source: 'ide-token', ok: true })).toBe('IDE GitHub sign-in (gh token) worked');
    expect(attemptLine({ source: 'provider-default', ok: false, summary: '401' })).toBe('The CLI’s own sign-in failed: 401');
    expect(attemptLine({ source: 'provider-default', ok: false })).toBe('The CLI’s own sign-in failed');
    const health = { state: 'healthy' } as MetaHealth;
    expect(healthNeedsAttention(undefined)).toBe(false);
    expect(healthNeedsAttention(health)).toBe(false);
    expect(healthNeedsAttention({ ...health, state: 'degraded' })).toBe(true);
  });
});
