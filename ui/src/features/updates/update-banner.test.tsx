import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { UpdateBanner } from './update-banner.js';
import { initialUpdateState, type UpdateState } from '../../lib/update-state.js';
import { getNotificationCenter } from '../../lib/notification-center.js';

const updateHook = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/use-app-updates.js', () => ({ useAppUpdates: updateHook }));

afterEach(() => { cleanup(); updateHook.mockReset(); });

function model(ui: Record<string, unknown>, supported = true, state: Partial<UpdateState> = {}) {
  return {
    supported, download: vi.fn(), install: vi.fn(), state: { ...initialUpdateState(), ...state },
    ui: { showBanner: true, tone: 'info', headline: 'Update available', detail: null, showProgress: false, stalled: false,
      progressPercent: 0, showActivity: false, canDownload: false, canInstall: false, autoInstall: true, dismissible: false, ...ui },
  };
}

it('renders nothing outside the desktop app or without an actionable update', () => {
  updateHook.mockReturnValue(model({}, false));
  const { container, rerender } = render(<UpdateBanner />);
  expect(container).toBeEmptyDOMElement();
  updateHook.mockReturnValue(model({ showBanner: false }));
  rerender(<UpdateBanner />);
  expect(container).toBeEmptyDOMElement();
});

it('shows download progress and downloads or installs automatically', () => {
  const value = model({ detail: '5 MB of 10 MB', showProgress: true, progressPercent: 50, stalled: true, canDownload: true, canInstall: true });
  updateHook.mockReturnValue(value);
  render(<UpdateBanner />);
  expect(screen.getByText('5 MB of 10 MB')).toHaveAttribute('title', '5 MB of 10 MB');
  const progress = screen.getByRole('progressbar');
  expect(progress).toHaveAttribute('aria-valuenow', '50');
  expect(progress).toHaveClass('is-stalled');
  fireEvent.click(screen.getByRole('button', { name: 'Update & restart' }));
  fireEvent.click(screen.getByRole('button', { name: 'Restart & install' }));
  expect(value.download).toHaveBeenCalledOnce();
  expect(value.install).toHaveBeenCalledOnce();
});

it('offers a guided download and can be dismissed until later', () => {
  updateHook.mockReturnValue(model({ canDownload: true, autoInstall: false, dismissible: true, showProgress: true, progressPercent: 10 }));
  render(<UpdateBanner />);
  expect(screen.getByRole('progressbar')).not.toHaveClass('is-stalled');
  expect(screen.getByRole('button', { name: 'Get update' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss update notification' }));
  expect(screen.queryByText('Update available')).toBeNull();
});

it('notifies when an update is ready and mirrors real download progress on the taskbar', () => {
  const setProgress = vi.fn();
  (globalThis as { desktop?: unknown }).desktop = { notifications: { setProgress } };
  updateHook.mockReturnValue(model({}, true, { status: 'downloading', total: 100, percent: 40 }));
  const { rerender, unmount } = render(<UpdateBanner />);
  expect(setProgress).toHaveBeenLastCalledWith(0.4);
  updateHook.mockReturnValue(model({}, true, { status: 'downloaded', total: 100, percent: 100, availableVersion: '2.0.0' }));
  rerender(<UpdateBanner />);
  expect(setProgress).toHaveBeenLastCalledWith(null);
  expect(getNotificationCenter().entries[0]).toMatchObject({ title: 'Update 2.0.0 ready', category: 'updates' });
  setProgress.mockClear();
  unmount();
  expect(setProgress).toHaveBeenCalledWith(null);
  delete (globalThis as { desktop?: unknown }).desktop;
});