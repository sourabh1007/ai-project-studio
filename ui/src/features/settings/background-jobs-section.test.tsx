import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import { BackgroundJobsSection } from './background-jobs-section.js';
import type { BackgroundJob, BackgroundJobsSnapshot } from './background-job-types.js';

const job: BackgroundJob = {
  id: 'memory', label: 'Memory optimization', description: 'Unused caches only', category: 'system', state: 'idle',
  active: 0, queued: 0, intervalMs: 30000, nextRunAt: 30000, startedAt: null, finishedAt: null,
  lastSuccessAt: null, lastError: null, runs: 0, paused: false, actions: ['run', 'pause'],
};
const snapshot = (jobs = [job]): BackgroundJobsSnapshot => ({ measuredAt: 1000, jobs });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
async function setup(get = vi.fn().mockResolvedValue(snapshot())) {
  const api = { getBackgroundJobs: get, backgroundJobAction: vi.fn().mockResolvedValue(snapshot([{ ...job, state: 'paused', paused: true, actions: ['run', 'resume'] }])) };
  const view = render(<ApiProvider value={api as unknown as ApiClient}><BackgroundJobsSection /></ApiProvider>);
  await act(async () => {});
  return { ...view, api };
}
describe('Background jobs', () => {
  it('groups actual statuses, filters categories and errors, and safely pauses future passes', async () => {
    const failing = { ...job, id: 'usage', label: 'Usage collector', category: 'usage' as const, state: 'error' as const, lastError: 'Collector failed', actions: [] };
    const { api } = await setup(vi.fn().mockResolvedValue(snapshot([job, failing])));
    expect(within(screen.getByRole('region', { name: 'System jobs' })).getByText('idle')).toBeVisible();
    expect(within(screen.getByRole('region', { name: 'Usage collection' })).getByText('error')).toBeVisible();
    fireEvent.click(screen.getByLabelText('Errors only'));
    expect(screen.queryByText('Memory optimization')).not.toBeInTheDocument();
    expect(screen.getByText('Collector failed')).toBeVisible();
    fireEvent.click(screen.getByLabelText('Errors only'));
    fireEvent.change(screen.getByLabelText('Job category'), { target: { value: 'system' } });
    expect(screen.queryByText('Usage collector')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search background jobs'), { target: { value: 'missing' } });
    expect(screen.getByText('No matching background jobs.')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Search background jobs'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pause Memory optimization' }));
    await act(async () => {});
    expect(api.backgroundJobAction).toHaveBeenCalledWith('memory', 'pause');
    expect(screen.getByRole('button', { name: 'Resume Memory optimization' })).toBeVisible();
  });
  it('never overlaps polls, preserves stale records on failure, and resumes after the window becomes visible', async () => {
    vi.useFakeTimers();
    let resolve!: (value: BackgroundJobsSnapshot) => void;
    const get = vi.fn().mockImplementationOnce(() => new Promise<BackgroundJobsSnapshot>((done) => { resolve = done; }))
      .mockRejectedValueOnce(new Error('offline')).mockResolvedValue(snapshot());
    const { unmount } = await setup(get);
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(get).toHaveBeenCalledOnce();
    await act(async () => resolve(snapshot()));
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.getByText('Memory optimization')).toBeVisible();
    expect(screen.getByText('Status unavailable')).toBeVisible();
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(get).toHaveBeenCalledTimes(2);
    visible.mockReturnValue('visible');
    await act(async () => fireEvent(document, new Event('visibilitychange')));
    expect(screen.getByText('idle')).toBeVisible();
    const signal = get.mock.calls[0][0] as AbortSignal;
    unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(get).toHaveBeenCalledTimes(3);
  });
  it('does not let an older status request overwrite a completed action or its success', async () => {
    let reject!: (error: Error) => void;
    const get = vi.fn().mockResolvedValueOnce(snapshot()).mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    await setup(get);
    await act(async () => fireEvent(document, new Event('visibilitychange')));
    fireEvent.click(screen.getByRole('button', { name: 'Pause Memory optimization' }));
    await act(async () => {});
    await act(async () => reject(new Error('outdated failure')));
    expect(screen.getByRole('button', { name: 'Resume Memory optimization' })).toBeVisible();
    expect(screen.queryByText('Status unavailable')).not.toBeInTheDocument();
  });
});

describe('Background job details and action failures', () => {
  it('describes unscheduled and pausing jobs', async () => {
    await setup(vi.fn().mockResolvedValue(snapshot([
      { ...job, id: 'a', label: 'Managed job', nextRunAt: null, intervalMs: null },
      { ...job, id: 'b', label: 'Stopped job', nextRunAt: null },
      { ...job, id: 'c', label: 'Pausing job', state: 'running', paused: true },
    ])));
    expect(screen.getByText('On demand / subsystem managed')).toBeVisible();
    expect(screen.getByText('Not scheduled')).toBeVisible();
    expect(screen.getByText(/pausing after this pass/)).toBeVisible();
  });
  it('reports failed actions and admits only one action at a time', async () => {
    const { api } = await setup(vi.fn().mockResolvedValue(snapshot([job, { ...job, id: 'other', label: 'Other job' }])));
    api.backgroundJobAction.mockRejectedValueOnce(new Error('Pause refused')).mockRejectedValueOnce('nope');
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Pause Memory optimization' }));
      fireEvent.click(screen.getByRole('button', { name: 'Pause Other job' }));
    });
    await act(async () => {});
    expect(api.backgroundJobAction).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Pause refused')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Run now Other job' }));
    await act(async () => {});
    expect(screen.getByText('Background job action failed.')).toBeVisible();
  });
});