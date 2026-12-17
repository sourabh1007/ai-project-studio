import { describe, it, expect, beforeEach, vi } from 'vitest';
import { activityFetch, describeRequest, isAbortError } from './api-context.js';
import {
  clearActivityError,
  endActivity,
  getActivitySnapshot,
} from '../lib/activity.js';
import { installClientLogReporter } from '../lib/client-log.js';
import { clearToasts, getToasts } from '../lib/toasts.js';

beforeEach(() => {
  while (getActivitySnapshot().pending > 0) {
    endActivity();
  }
  clearActivityError();
  vi.restoreAllMocks();
});

describe('isAbortError', () => {
  it('recognizes a DOMException named AbortError', () => {
    expect(isAbortError(new DOMException('signal is aborted without reason', 'AbortError'))).toBe(true);
  });

  it('recognizes a plain Error named AbortError', () => {
    const err = new Error('signal is aborted without reason');
    err.name = 'AbortError';
    expect(isAbortError(err)).toBe(true);
  });

  it('rejects other errors', () => {
    expect(isAbortError(new TypeError('Failed to fetch'))).toBe(false);
    expect(isAbortError('nope')).toBe(false);
    expect(isAbortError(null)).toBe(false);
  });
});

describe('activityFetch', () => {
  it('reports a successful request without an error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 200 })));
    await activityFetch('/api/health');
    expect(getActivitySnapshot()).toEqual({ pending: 0, label: null, error: null });
  });

  it('records a friendly label as the error for a non-ok response', async () => {
    const report = vi.fn();
    installClientLogReporter({ report });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 500 })));
    await activityFetch('/api/health');
    expect(getActivitySnapshot().error).toBe('Working…');
    expect(report).toHaveBeenCalledWith({ level: 'error', source: 'api', message: 'GET /api/health failed with HTTP 500', detail: 'Working…' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    await activityFetch('/api/health', { method: 'post' });
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ level: 'warn', message: 'POST /api/health failed with HTTP 404' }));
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(activityFetch('/api/health', { method: 'PUT' })).rejects.toThrow('Failed to fetch');
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'PUT /api/health failed: Failed to fetch' }));
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue('down'));
    await expect(activityFetch('/api/health')).rejects.toBe('down');
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'GET /api/health failed: Working…' }));
    installClientLogReporter(null);
  });

  it('raises a toast only for server failures of user changes, not reads or validation errors', async () => {
    clearToasts();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 500 })));
    await activityFetch('/api/health');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 422 })));
    await activityFetch('/api/settings', { method: 'PUT' });
    expect(getToasts()).toEqual([]);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
    await activityFetch('/api/settings', { method: 'PUT' });
    await activityFetch('/api/settings', { method: 'PUT' });
    expect(getToasts()).toMatchObject([{ kind: 'error', title: 'Saving failed', count: 2,
      message: "The app's backend returned HTTP 503. Details are in the app log." }]);
    clearToasts();
  });

  it('does not surface a cancelled request as a failure', async () => {
    const abortError = new DOMException('signal is aborted without reason', 'AbortError');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(abortError));
    await expect(activityFetch('/api/meta/pools')).rejects.toBe(abortError);
    expect(getActivitySnapshot()).toEqual({ pending: 0, label: null, error: null });
  });

  it('surfaces a genuine network failure with its message', async () => {
    const networkError = new TypeError('Failed to fetch');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(networkError));
    await expect(activityFetch('/api/meta/pools')).rejects.toBe(networkError);
    expect(getActivitySnapshot().error).toBe('Failed to fetch');
  });

  it('cancels only its own delayed request when requests finish out of order', async () => {
    let cancel!: (reason: unknown) => void;
    const delayed = new Promise<Response>((_resolve, reject) => { cancel = reject; });
    vi.stubGlobal('fetch', vi.fn()
      .mockReturnValueOnce(delayed)
      .mockResolvedValueOnce(new Response(null, { status: 200 })));
    const pending = activityFetch('/api/pulls');
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await activityFetch('/api/other');
    expect(getActivitySnapshot()).toMatchObject({ pending: 1, label: 'Loading pull requests…' });
    cancel(new DOMException('Cancelled', 'AbortError'));
    await rejected;
    expect(getActivitySnapshot()).toEqual({ pending: 0, label: null, error: null });
  });
});

describe('describeRequest', () => {
  it('falls back to a generic label for an unmatched GET', () => {
    expect(describeRequest('GET', '/api/unknown')).toBe('Working…');
  });

  it('describes a PUT as saving', () => {
    expect(describeRequest('PUT', '/api/config/meta')).toBe('Saving…');
  });
});

describe('describeRequest', () => {
  it.each([
    ['POST', '/repos/1/pulls', 'Checking out pull request…'],
    ['GET', '/repos/1/pulls?state=open', 'Loading pull requests…'],
    ['POST', '/github/signin', 'Signing in…'],
    ['POST', '/repos', 'Adding repository…'],
    ['GET', '/providers/github/repos', 'Loading repositories…'],
    ['POST', '/features/1/summary', 'Generating summary…'],
    ['POST', '/features/1/tasks/generate', 'Generating tasks…'],
    ['post', '/features/1/sessions', 'Starting session…'],
    ['POST', '/skills', 'Saving skill…'],
    ['DELETE', '/features/1', 'Deleting…'],
    ['PUT', '/config', 'Saving…'],
    ['GET', '/features', 'Working…'],
  ])('labels %s %s as "%s"', (method, path, label) => {
    expect(describeRequest(method, path)).toBe(label);
  });
});
