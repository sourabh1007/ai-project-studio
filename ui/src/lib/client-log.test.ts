import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClientLogReporter, describeThrown, installClientLogReporter, reportClientError } from './client-log.js';

afterEach(() => installClientLogReporter(null));

describe('client log reporter', () => {
  it('batches entries, skips repeats within the window and never throws when sending fails', async () => {
    const send = vi.fn().mockRejectedValue(new Error('offline'));
    const flushes: (() => void)[] = [];
    let now = 0;
    const reporter = createClientLogReporter({ send, now: () => now, schedule: (flush) => flushes.push(flush), dedupeMs: 100 });
    reporter.report({ level: 'error', source: 'window', message: 'boom' });
    reporter.report({ level: 'error', source: 'window', message: 'boom' });
    reporter.report({ level: 'warn', source: 'api', message: 'slow' });
    expect(flushes).toHaveLength(1);
    flushes[0]!();
    expect(send).toHaveBeenCalledWith([
      { level: 'error', source: 'window', message: 'boom', at: '1970-01-01T00:00:00.000Z' },
      { level: 'warn', source: 'api', message: 'slow', at: '1970-01-01T00:00:00.000Z' },
    ]);
    await Promise.resolve();
    now = 150;
    reporter.report({ level: 'error', source: 'window', message: 'boom' });
    expect(flushes).toHaveLength(2);
  });

  it('bounds the queue and the memory of seen messages', () => {
    const send = vi.fn().mockResolvedValue({});
    const flushes: (() => void)[] = [];
    const reporter = createClientLogReporter({ send, now: () => 0, schedule: (flush) => flushes.push(flush) });
    for (let index = 0; index < 250; index += 1) reporter.report({ level: 'error', source: 'render', message: `m${index}` });
    flushes[0]!();
    expect(send.mock.calls[0]![0]).toHaveLength(20);
    reporter.report({ level: 'error', source: 'render', message: 'm0' });
    expect(flushes).toHaveLength(2);
  });

  it('reports through the installed reporter only', () => {
    const report = vi.fn();
    reportClientError({ level: 'error', source: 'window', message: 'ignored' });
    installClientLogReporter({ report });
    reportClientError({ level: 'error', source: 'window', message: 'seen' });
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('describes anything thrown', () => {
    const error = new TypeError('bad');
    expect(describeThrown(error)).toEqual({ message: 'TypeError: bad', stack: error.stack });
    expect(describeThrown(Object.assign(new Error('x'), { stack: '' }))).toEqual({ message: 'Error: x' });
    expect(describeThrown('text')).toEqual({ message: 'text' });
    expect(describeThrown({ code: 1 })).toEqual({ message: '{"code":1}' });
    expect(describeThrown(undefined)).toEqual({ message: 'undefined' });
  });
});
