import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { Session } from '../../lib/types.js';
import { FILE_REFRESH_MS, SessionFileView } from './session-file-view.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (window as unknown as { desktop?: unknown }).desktop;
});

const session = { id: 's1', featureId: 'f1', name: 'Deck' } as Session;

function file(content: string, extra: Record<string, unknown> = {}) {
  return { path: 'C:/s/deck.html', exists: true, tooLarge: false, content, encoding: 'utf8', ...extra };
}

it('shows an HTML deck with its scripts, refreshes it live and keeps the frame while unchanged', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const getSessionFileContent = vi.fn().mockResolvedValue(file('<h1>One</h1>'));
  const api = { getSessionFileContent } as unknown as ApiClient;
  const onModeChange = vi.fn();
  const onPopOut = vi.fn();
  const revealFile = vi.fn();
  (window as unknown as { desktop: unknown }).desktop = { revealFile };
  render(<ApiProvider value={api}><SessionFileView session={session} path="C:/s/deck.html" onModeChange={onModeChange} onPopOut={onPopOut} /></ApiProvider>);
  const frame = await screen.findByTitle('Preview of deck.html');
  expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
  await act(async () => { await vi.advanceTimersByTimeAsync(FILE_REFRESH_MS); });
  expect(getSessionFileContent).toHaveBeenCalledTimes(2);
  expect(screen.getByTitle('Preview of deck.html')).toBe(frame);
  getSessionFileContent.mockResolvedValue(file('<h1>Two</h1>'));
  fireEvent.click(screen.getByRole('button', { name: 'Reload file' }));
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByTitle('Preview of deck.html').getAttribute('srcdoc')).toContain('Two');
  fireEvent.click(screen.getByRole('button', { name: 'Source' }));
  expect(onModeChange).toHaveBeenCalledWith('source');
  fireEvent.click(screen.getByRole('button', { name: 'Open in a new window' }));
  expect(onPopOut).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Reveal' }));
  expect(revealFile).toHaveBeenCalledWith('C:/s/deck.html');
});

it('shows the source of other files, images, missing and oversized files, and read errors', async () => {
  const getSessionFileContent = vi.fn().mockResolvedValue(file('const a = 1;'));
  const api = { getSessionFileContent } as unknown as ApiClient;
  const view = render(<ApiProvider value={api}><SessionFileView session={session} path="src/a.ts" /></ApiProvider>);
  expect(await screen.findByText('const a = 1;')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Source' })).toBeNull();
  getSessionFileContent.mockRejectedValueOnce(new Error('denied'));
  fireEvent.click(screen.getByRole('button', { name: 'Reload file' }));
  expect(await screen.findByText('Showing the last copy: denied')).toBeVisible();
  view.unmount();

  getSessionFileContent.mockRejectedValueOnce(new Error('Only files inside this session'));
  const failed = render(<ApiProvider value={api}><SessionFileView session={session} path="x.txt" /></ApiProvider>);
  expect(await screen.findByText('Only files inside this session')).toBeVisible();
  failed.unmount();

  getSessionFileContent.mockResolvedValueOnce(file('AQID', { encoding: 'base64' }));
  const image = render(<ApiProvider value={api}><SessionFileView session={session} path="chart.bin" mode="source" /></ApiProvider>);
  expect(await screen.findByAltText('Preview of chart.bin')).toBeVisible();
  image.unmount();

  getSessionFileContent.mockResolvedValueOnce(file('', { exists: false }));
  const missing = render(<ApiProvider value={api}><SessionFileView session={session} path="new.txt" /></ApiProvider>);
  expect(await screen.findByText(/does not exist \(yet\)/)).toBeVisible();
  missing.unmount();

  getSessionFileContent.mockResolvedValueOnce(file('', { tooLarge: true }));
  render(<ApiProvider value={api}><SessionFileView session={session} path="huge.md" mode="source" onModeChange={vi.fn()} /></ApiProvider>);
  expect(await screen.findByText('This file is too large to show here.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Preview' })).toBeVisible();
});

it('keeps unchanged source, clears a recovered error, switches back to the preview and ignores late reads', async () => {
  const getSessionFileContent = vi.fn().mockResolvedValue(file('# Notes'));
  const api = { getSessionFileContent } as unknown as ApiClient;
  const onModeChange = vi.fn();
  const view = render(<ApiProvider value={api}><SessionFileView session={session} path="notes.md" mode="source" onModeChange={onModeChange} /></ApiProvider>);
  const source = await screen.findByText('# Notes');
  fireEvent.click(screen.getByRole('button', { name: 'Reload file' }));
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByText('# Notes')).toBe(source);
  getSessionFileContent.mockRejectedValueOnce(new Error('busy'));
  fireEvent.click(screen.getByRole('button', { name: 'Reload file' }));
  expect(await screen.findByText('Showing the last copy: busy')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Reload file' }));
  await act(async () => { await Promise.resolve(); });
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
  expect(onModeChange).toHaveBeenCalledWith('preview');
  let settle!: (value: unknown) => void;
  getSessionFileContent.mockReturnValueOnce(new Promise((resolve) => { settle = resolve; }));
  fireEvent.click(screen.getByRole('button', { name: 'Reload file' }));
  view.unmount();
  await act(async () => { settle(file('# Late')); });
  expect(screen.queryByText('# Late')).toBeNull();
});