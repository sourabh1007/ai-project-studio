import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotificationSettings } from './notification-settings.js';
import { getNotificationCenter } from '../../lib/notification-center.js';
import { DEFAULT_NOTIFICATION_PREFERENCES, getNotificationPreferences } from '../../lib/notification-preferences.js';

afterEach(() => {
  delete (globalThis as { desktop?: unknown }).desktop;
  vi.restoreAllMocks();
});

const check = (name: string) => screen.getByRole('checkbox', { name });

describe('NotificationSettings', () => {
  it('saves every preference immediately and resets to defaults', () => {
    render(<NotificationSettings />);
    expect(screen.getByText(/Available in the desktop app/)).toBeInTheDocument();
    fireEvent.click(check('Only when the app is in the background'));
    fireEvent.click(check('Show unread count on the taskbar or dock'));
    fireEvent.click(check('Flash the taskbar or bounce the dock'));
    fireEvent.click(check('AI work: in-app toasts'));
    fireEvent.click(check('System: desktop notifications'));
    expect(getNotificationPreferences()).toMatchObject({ onlyInBackground: false, taskbarBadge: false, taskbarFlash: false });
    expect(getNotificationPreferences().categories.ai.toast).toBe(false);
    expect(getNotificationPreferences().categories.system.os).toBe(true);
    fireEvent.click(check('Show desktop notifications'));
    expect(check('Only when the app is in the background')).toBeDisabled();
    expect(check('Errors: desktop notifications')).toBeDisabled();

    expect(screen.getByLabelText('Quiet hours start')).toBeDisabled();
    fireEvent.click(check('Quiet hours'));
    fireEvent.change(screen.getByLabelText('Quiet hours start'), { target: { value: '21:30' } });
    fireEvent.change(screen.getByLabelText('Quiet hours end'), { target: { value: '06:15' } });
    fireEvent.change(screen.getByLabelText('Quiet hours end'), { target: { value: '' } });
    expect(getNotificationPreferences().quietHours).toEqual({ enabled: true, start: '21:30', end: '06:15' });

    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect(getNotificationPreferences()).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
  });

  it('reports when preferences cannot be saved', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    render(<NotificationSettings />);
    fireEvent.click(check('Show desktop notifications'));
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't save notification settings");
  });

  it('sends a test notification and explains where it went', () => {
    render(<NotificationSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'Send test notification' }));
    expect(screen.getByRole('status')).toHaveTextContent('Desktop notifications are only available in the desktop app.');
    expect(getNotificationCenter().entries[0]).toMatchObject({ title: 'Test notification', category: 'system' });

    const show = vi.fn().mockResolvedValue({ shown: true });
    (globalThis as { desktop?: unknown }).desktop = { notifications: { show } };
    fireEvent.click(screen.getByRole('button', { name: 'Send test notification' }));
    expect(screen.getByRole('status')).toHaveTextContent('Sent to the notification centre and the desktop.');
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ title: 'Test notification', onlyWhenBackground: false }));
  });
});
