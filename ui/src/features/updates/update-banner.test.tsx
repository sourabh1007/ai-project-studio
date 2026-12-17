import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { UpdateBanner } from './update-banner.js';

const updateHook = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/use-app-updates.js', () => ({ useAppUpdates: updateHook }));

afterEach(() => { cleanup(); updateHook.mockReset(); });

function model(ui: Record<string, unknown>, supported = true) {
  return {
    supported, download: vi.fn(), install: vi.fn(),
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
