import { act, render, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useTransitionNotification } from './use-transition-notification.js';
import { useBugBashNotifications, useNewTaskNotifications } from './use-agent-run-notifications.js';
import { getNotificationCenter } from '../../lib/notification-center.js';
import { requestViewSection, useViewSection } from '../../hooks/use-view-section.js';
import type { BugBashRun, NewTaskRun } from '../../lib/types.js';

const feature = { id: 'f1', name: 'Caching' };
const titles = () => getNotificationCenter().entries.map((entry) => entry.title);

describe('useTransitionNotification', () => {
  it('notifies only for real transitions, with the latest describer', () => {
    const describe = vi.fn((previous: number | null, next: number) =>
      previous !== null && next > previous ? { kind: 'info' as const, title: `up to ${next}`, toast: true } : null);
    const { rerender } = renderHook(({ value }) => useTransitionNotification(value, describe), { initialProps: { value: 1 } });
    expect(describe).toHaveBeenCalledWith(null, 1);
    rerender({ value: 1 });
    expect(describe).toHaveBeenCalledTimes(1);
    rerender({ value: 3 });
    rerender({ value: 2 });
    expect(titles()).toEqual(['up to 3']);
  });
});

describe('agent run notifications', () => {
  it('follows a New Task plan and implementation through the page busy flags', () => {
    const run = (status: NewTaskRun['status'], extra: Partial<NewTaskRun> = {}) => ({ id: 'r1', status, error: null, prNumber: null, title: null, ...extra }) as NewTaskRun;
    const { rerender } = renderHook((props: { run: NewTaskRun | null; loading: boolean; planning: boolean; implementing: boolean }) =>
      useNewTaskNotifications(feature, 'a1', props.run, props), {
      initialProps: { run: null, loading: true, planning: false, implementing: false } as { run: NewTaskRun | null; loading: boolean; planning: boolean; implementing: boolean },
    });
    rerender({ run: run('draft'), loading: false, planning: false, implementing: false });
    rerender({ run: run('draft'), loading: false, planning: true, implementing: false });
    rerender({ run: run('planned'), loading: false, planning: true, implementing: false });
    rerender({ run: run('planned'), loading: false, planning: false, implementing: false });
    rerender({ run: run('planned'), loading: false, planning: false, implementing: true });
    rerender({ run: run('pr-created', { prNumber: 4, title: 'Cache' }), loading: false, planning: false, implementing: false });
    rerender({ run: null, loading: false, planning: false, implementing: false });
    expect(titles()).toEqual(['Implementation finished', 'Plan ready for review']);
  });

  it('follows Bug Bash generation and runs', () => {
    const run = (status: BugBashRun['status']) => ({ id: 'r1', status, error: null, scenarios: [] }) as unknown as BugBashRun;
    const { rerender } = renderHook((props: { run: BugBashRun | null; loading: boolean; generating: boolean; running: boolean }) =>
      useBugBashNotifications(feature, 'b1', props.run, props), {
      initialProps: { run: run('generated'), loading: false, generating: false, running: true } as { run: BugBashRun | null; loading: boolean; generating: boolean; running: boolean },
    });
    rerender({ run: run('reported'), loading: false, generating: false, running: false });
    rerender({ run: run('reported'), loading: true, generating: false, running: false });
    rerender({ run: null, loading: false, generating: true, running: false });
    rerender({ run: null, loading: false, generating: false, running: false });
    expect(titles()).toEqual(['Bug bash finished']);
  });
});

describe('useViewSection', () => {
  function Probe({ view, onSection }: { view: string; onSection: (section: string) => void }) {
    useViewSection(view, onSection);
    return null;
  }

  it('delivers sections requested before and after mount to the matching view only', () => {
    requestViewSection('settings', 'notifications');
    const settings = vi.fn();
    const planner = vi.fn();
    const { unmount } = render(<><Probe view="settings" onSection={settings} /><Probe view="planner" onSection={planner} /></>);
    expect(settings).toHaveBeenCalledWith('notifications');
    act(() => requestViewSection('planner', 'meetings'));
    expect(planner).toHaveBeenCalledWith('meetings');
    expect(settings).toHaveBeenCalledTimes(1);
    unmount();
    act(() => requestViewSection('planner', 'tasks'));
    const later = vi.fn();
    render(<Probe view="planner" onSection={later} />);
    expect(later).toHaveBeenCalledWith('tasks');
  });
});
