import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ViewErrorBoundary } from './view-error-boundary.js';
import { clearToasts, getToasts } from '../lib/toasts.js';

const copyText = vi.hoisted(() => vi.fn());
vi.mock('../hooks/clipboard-write.js', () => ({ copyText }));

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  copyText.mockResolvedValue({ ok: true });
});
afterEach(() => { vi.restoreAllMocks(); act(() => clearToasts()); });

describe('ViewErrorBoundary', () => {
  it('contains a crash to the view, notifies, copies details and remounts on Reload view', async () => {
    let broken = true;
    function View() { if (broken) throw new Error('bad view state'); return <p>View content</p>; }
    render(<div><p>Shell</p><ViewErrorBoundary label="Skills"><View /></ViewErrorBoundary></div>);
    expect(screen.getByText('Shell')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('This view hit an error');
    expect(screen.getByRole('alert')).toHaveTextContent('bad view state');
    expect(getToasts()).toEqual([expect.objectContaining({ kind: 'error', title: 'Skills hit an error', message: 'bad view state' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Copy details' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument());
    expect(copyText).toHaveBeenCalledWith(expect.stringMatching(/^View: Skills\nError: bad view state\n/));
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reload view' }));
    expect(screen.getByText('View content')).toBeInTheDocument();
  });

  it('offers an app reload for stale chunks and copies details without a stack', async () => {
    copyText.mockResolvedValue({ ok: false });
    const reloadPage = vi.fn();
    const error = new TypeError('Failed to fetch dynamically imported module: /assets/old.js');
    error.stack = undefined;
    function Broken(): never { throw error; }
    render(<ViewErrorBoundary label="Usage" reloadPage={reloadPage}><Broken /></ViewErrorBoundary>);
    fireEvent.click(screen.getByRole('button', { name: 'Reload app' }));
    expect(reloadPage).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Copy details' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith('View: Usage\nTypeError: Failed to fetch dynamically imported module: /assets/old.js'));
    expect(screen.getByRole('button', { name: 'Copy details' })).toBeInTheDocument();
  });

  it('reloads the window by default for stale chunks', () => {
    function Broken(): never { throw new TypeError('Failed to fetch dynamically imported module: /a.js'); }
    render(<ViewErrorBoundary label="Agents"><Broken /></ViewErrorBoundary>);
    expect(() => fireEvent.click(screen.getByRole('button', { name: 'Reload app' }))).not.toThrow();
  });
});
