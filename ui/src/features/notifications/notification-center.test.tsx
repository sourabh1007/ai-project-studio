import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotificationCenter, formatRelativeTime } from './notification-center.js';
import {
  getNotificationCenter, recordNotification, requestNotificationCenter, setNotificationNavigator, type RecordInput,
} from '../../lib/notification-center.js';

afterEach(() => vi.useRealTimers());

const record = (overrides: Partial<RecordInput>) => recordNotification({
  key: overrides.title ?? 'k', kind: 'info', category: 'system', severity: 'info', title: 'Item', message: null, ...overrides,
});

function renderCenter() {
  const onOpenSettings = vi.fn();
  render(<><button type="button">Elsewhere</button><NotificationCenter shortcut="Ctrl+Shift+N" onOpenSettings={onOpenSettings} /></>);
  return { onOpenSettings, bell: () => screen.getByRole('button', { name: /^Notifications/ }) };
}

describe('formatRelativeTime', () => {
  it('reads naturally from seconds to days', () => {
    const now = new Date(2026, 5, 15, 12).getTime();
    expect(formatRelativeTime(now - 10_000, now)).toBe('just now');
    expect(formatRelativeTime(now + 10_000, now)).toBe('just now');
    expect(formatRelativeTime(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(formatRelativeTime(now - 3 * 3_600_000, now)).toBe('3 h ago');
    expect(formatRelativeTime(now - 30 * 3_600_000, now)).toBe('yesterday');
    expect(formatRelativeTime(now - 5 * 86_400_000, now)).toBe(new Date(now - 5 * 86_400_000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
  });
});

describe('NotificationCenter', () => {
  it('shows the unread count on the bell and an empty state', () => {
    const { bell } = renderCenter();
    expect(bell()).toHaveAccessibleName('Notifications');
    fireEvent.click(bell());
    const dialog = screen.getByRole('dialog', { name: 'Notifications' });
    expect(within(dialog).getByText("You're all caught up")).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Mark all as read' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Clear all notifications' })).toBeDisabled();
    act(() => { for (let index = 0; index < 100; index += 1) record({ title: `n${index}`, kind: index ? 'info' : 'warning' }); });
    expect(bell()).toHaveAccessibleName('Notifications, 100 unread');
    expect(bell()).toHaveTextContent('99+');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear all notifications' }));
    expect(bell()).toHaveAccessibleName('Notifications');
  });

  it('lists entries with details, filters by category and manages read state', () => {
    act(() => {
      record({ title: 'Review finished', kind: 'success', category: 'ai', message: 'PR #4', source: 'Review Board' });
      record({ title: 'Backend lost', kind: 'error', category: 'errors' });
      record({ title: 'Backend lost', kind: 'error', category: 'errors' });
    });
    const { bell } = renderCenter();
    expect(bell()).toHaveAccessibleName('Notifications, 2 unread');
    fireEvent.click(bell());
    const dialog = screen.getByRole('dialog');
    const items = within(dialog).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Unread: Backend lost×2');
    expect(within(items[0]!).getByLabelText('2 times')).toBeInTheDocument();
    expect(within(items[0]!).getByRole('img', { name: 'Error' })).toBeInTheDocument();
    expect(items[1]).toHaveTextContent('PR #4');
    expect(items[1]).toHaveTextContent('just now·AI work·Review Board');
    fireEvent.click(items[1]!);
    expect(screen.getByText('1 unread')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: /AI work/ }));
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: /Meetings/ }));
    expect(within(dialog).getByText('Nothing in this category')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: /^All/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark all as read' }));
    expect(bell()).toHaveAccessibleName('Notifications');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Dismiss Backend lost' }));
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: /Errors/ }));
    expect(within(dialog).getByRole('button', { name: 'Clear Errors notifications' })).toBeDisabled();
    act(() => {
      record({ title: 'Merged', groupTitle: (count) => `${count} merged`, category: 'ai' });
      record({ title: 'Merged', groupTitle: (count) => `${count} merged`, category: 'ai' });
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /AI work/ }));
    expect(within(dialog).getByText('2 merged')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('2 times')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear AI work notifications' }));
    expect(getNotificationCenter().entries).toEqual([]);
  });

  it('runs an entry action, closes and returns focus to the bell', () => {
    const navigate = vi.fn();
    setNotificationNavigator(navigate);
    act(() => {
      record({ title: 'Plan ready', actionLabel: 'Open task', target: { kind: 'view', view: 'planner' } });
      record({ title: 'No action target', actionLabel: 'Open' });
    });
    const { bell } = renderCenter();
    bell().focus();
    fireEvent.click(bell());
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByRole('button', { name: 'Open' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Open task' }));
    expect(navigate).toHaveBeenCalledWith({ kind: 'view', view: 'planner' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(bell()).toHaveFocus();
  });

  it('closes with Escape, the shortcut, outside clicks, the close button and the settings link', () => {
    const { bell, onOpenSettings } = renderCenter();
    const open = () => fireEvent.click(bell());
    open();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    open();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'N', ctrlKey: true, shiftKey: true });
    expect(screen.queryByRole('dialog')).toBeNull();
    open();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'n', metaKey: true, shiftKey: true });
    expect(screen.queryByRole('dialog')).toBeNull();
    open();
    fireEvent.mouseDown(screen.getByRole('dialog'));
    fireEvent.mouseDown(bell());
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Close notifications' }));
    open();
    fireEvent.click(bell());
    expect(screen.queryByRole('dialog')).toBeNull();
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Notification settings' }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens or toggles on request, refreshes relative times and announces quiet entries', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(new Date(2026, 0, 1, 12));
    renderCenter();
    expect(screen.getByRole('status')).toHaveTextContent('');
    act(() => { record({ title: 'Synced', message: 'All good', announce: true }); });
    expect(screen.getByRole('status')).toHaveTextContent('Synced. All good');
    act(() => requestNotificationCenter('open'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    act(() => requestNotificationCenter('open'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('just now')).toBeInTheDocument();
    act(() => { vi.setSystemTime(new Date(2026, 0, 1, 12, 4, 30)); vi.advanceTimersByTime(30_000); });
    expect(screen.getByText('5 min ago')).toBeInTheDocument();
    act(() => requestNotificationCenter('toggle'));
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => requestNotificationCenter('toggle'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
