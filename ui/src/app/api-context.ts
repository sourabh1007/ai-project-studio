import { createContext, useContext } from 'react';
import { createApiClient, type ApiClient, type FetchLike } from '../lib/api.js';
import { resolveApiBase } from '../lib/api-base.js';
import { beginActivity, endActivity, failActivity } from '../lib/activity.js';
import { reportClientError } from '../lib/client-log.js';
import { notify } from '../lib/toasts.js';

/**
 * Derives a short, human-readable status-bar label from a request so the user
 * always sees what the app is doing (e.g. "Checking out pull request…") rather
 * than a blank spinner. Falls back to a generic "Working…".
 */
export function describeRequest(method: string, path: string): string {
  const p = path.split('?')[0];
  const m = method.toUpperCase();
  if (p.endsWith('/pulls') && m === 'POST') return 'Checking out pull request…';
  if (p.endsWith('/pulls')) return 'Loading pull requests…';
  if (p.includes('/signin')) return 'Signing in…';
  if (p.endsWith('/repos') && m === 'POST') return 'Adding repository…';
  if (p.includes('/providers/') && p.includes('/repos'))
    return 'Loading repositories…';
  if (p.endsWith('/summary') && m === 'POST') return 'Generating summary…';
  if (p.includes('/tasks/generate')) return 'Generating tasks…';
  if (p.endsWith('/sessions') && m === 'POST') return 'Starting session…';
  if (p.includes('/skills') && m === 'POST') return 'Saving skill…';
  if (m === 'DELETE') return 'Deleting…';
  if (m === 'POST' || m === 'PUT') return 'Saving…';
  return 'Working…';
}

/** True for a deliberately cancelled request (superseded run, unmount, a
 * client-side GET timeout, …). These are routine, not failures — surfacing
 * the browser's raw "signal is aborted without reason" text as a persistent
 * red banner is misleading and, worse, never clears on its own while nothing
 * else is in flight (e.g. while the user is just sitting on a settings page).
 */
export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

/**
 * A fetch wrapper that reports every request into the global activity store so
 * the status bar reflects in-flight work and surfaces failures. Errors are
 * re-thrown unchanged so callers still handle them inline.
 */
export const activityFetch: FetchLike = async (input, init) => {
  const label = describeRequest(init?.method ?? 'GET', String(input));
  const token = beginActivity(label);
  try {
    const response = await fetch(input, init);
    if (response.ok) {
      endActivity(token);
    } else {
      const method = (init?.method ?? 'GET').toUpperCase();
      reportClientError({ level: response.status >= 500 ? 'error' : 'warn', source: 'api',
        message: `${method} ${String(input)} failed with HTTP ${response.status}`, detail: label });
      failActivity(label, token, { report: false });
      // A change the user asked for failed unexpectedly. Reads (polling) stay
      // in the status bar, and 4xx validation errors are shown by the form.
      if (method !== 'GET' && response.status >= 500) {
        notify({ kind: 'error', title: `${label.replace(/…$/, '')} failed`, key: `api:${label}`,
          message: `The app's backend returned HTTP ${response.status}. Details are in the app log.` });
      }
    }
    return response;
  } catch (err) {
    if (isAbortError(err)) {
      // A cancelled request is not a failure worth alarming the user over.
      endActivity(token);
    } else {
      const message = err instanceof Error ? err.message : label;
      reportClientError({ level: 'error', source: 'api',
        message: `${(init?.method ?? 'GET').toUpperCase()} ${String(input)} failed: ${message}`, detail: label });
      failActivity(message, token, { report: false });
    }
    throw err;
  }
};

/**
 * Single shared API client. The base URL is config-driven: in the packaged
 * desktop app the Electron preload injects an absolute `window.__CW_API_BASE__`
 * (there is no dev proxy over file://); in the browser it falls back to the
 * Vite-proxied `/api`.
 */
export const apiClient: ApiClient = createApiClient({
  baseUrl: resolveApiBase(
    typeof window !== 'undefined' ? window.__CW_API_BASE__ : undefined,
    import.meta.env.VITE_API_BASE,
  ),
  fetchImpl: activityFetch,
});

const ApiContext = createContext<ApiClient>(apiClient);

export const ApiProvider = ApiContext.Provider;

/** Access the shared API client from any component. */
export function useApi(): ApiClient {
  return useContext(ApiContext);
}
