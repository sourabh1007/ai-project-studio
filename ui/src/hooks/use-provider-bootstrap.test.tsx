import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../app/api-context.js';
import type { ApiClient, ProviderSelectionInfo } from '../lib/api.js';
import { PROVIDER_CHANGED, PROVIDER_PREFERENCES_CHANGED } from '../lib/provider-selection.js';
import {
  PROVIDER_BOOTSTRAP_FRESH_MS,
  loadProviderBootstrap,
  useProviderBootstrap,
} from './use-provider-bootstrap.js';

const info = (defaultProvider: string): ProviderSelectionInfo => ({
  defaultProvider, selectionRequired: false, providers: [{ id: defaultProvider, installed: true }],
} as ProviderSelectionInfo);

function client(fetch: () => Promise<ProviderSelectionInfo>): ApiClient {
  return { getProviderBootstrap: vi.fn(fetch) } as unknown as ApiClient;
}

describe('loadProviderBootstrap', () => {
  it('shares in-flight requests and reuses a fresh result across wrapped clients', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const api = client(() => Promise.resolve(info('copilot')));
      const wrapped = { ...api };
      const [first, second] = await Promise.all([loadProviderBootstrap(api), loadProviderBootstrap(wrapped)]);
      expect(first).toBe(second);
      expect(await loadProviderBootstrap(api)).toBe(first);
      expect(api.getProviderBootstrap).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(PROVIDER_BOOTSTRAP_FRESH_MS);
      await loadProviderBootstrap(api);
      expect(api.getProviderBootstrap).toHaveBeenCalledTimes(2);
      await loadProviderBootstrap(api, { force: true });
      expect(api.getProviderBootstrap).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never lets an older response overwrite a newer one, and does not cache failures', async () => {
    const resolvers: ((value: ProviderSelectionInfo) => void)[] = [];
    const api = client(() => new Promise((resolve) => { resolvers.push(resolve); }));
    const { result } = renderHook(() => useProviderBootstrap(), {
      wrapper: ({ children }: { children: ReactNode }) => <ApiProvider value={api}>{children}</ApiProvider>,
    });
    await waitFor(() => expect(resolvers).toHaveLength(1));
    const newer = loadProviderBootstrap(api, { force: true });
    await act(async () => { resolvers[1](info('claude')); await newer; });
    expect(result.current?.defaultProvider).toBe('claude');
    await act(async () => { resolvers[0](info('copilot')); await Promise.resolve(); });
    expect(result.current?.defaultProvider).toBe('claude');

    const failing = { getProviderBootstrap: vi.fn(() => { throw new Error('offline'); }) } as unknown as ApiClient;
    await expect(loadProviderBootstrap(failing)).rejects.toThrow('offline');
    await expect(loadProviderBootstrap(failing)).rejects.toThrow('offline');
    expect(failing.getProviderBootstrap).toHaveBeenCalledTimes(2);
  });

  it('shows announced selections at once and refetches instead of joining stale requests', async () => {
    let resolveStale!: (value: ProviderSelectionInfo) => void;
    const api = client(() => new Promise((resolve) => { resolveStale = resolve; }));
    const { result } = renderHook(() => useProviderBootstrap(), {
      wrapper: ({ children }: { children: ReactNode }) => <ApiProvider value={api}>{children}</ApiProvider>,
    });
    await waitFor(() => expect(api.getProviderBootstrap).toHaveBeenCalledOnce());
    act(() => { window.dispatchEvent(new CustomEvent(PROVIDER_CHANGED, { detail: info('agency') })); });
    expect(result.current?.defaultProvider).toBe('agency');
    await act(async () => { resolveStale(info('copilot')); await Promise.resolve(); });
    expect(result.current?.defaultProvider).toBe('agency');
    // A partial preference change only marks the cache stale.
    act(() => { window.dispatchEvent(new CustomEvent(PROVIDER_PREFERENCES_CHANGED, { detail: { defaultProvider: 'x' } })); });
    expect(result.current?.defaultProvider).toBe('agency');
    vi.mocked(api.getProviderBootstrap).mockResolvedValue(info('claude'));
    await act(async () => { await loadProviderBootstrap(api); });
    expect(result.current?.defaultProvider).toBe('claude');
    expect(api.getProviderBootstrap).toHaveBeenCalledTimes(2);
  });

  it('keeps the hook quiet when the mount load fails', async () => {
    const api = client(() => Promise.reject(new Error('offline')));
    const { result } = renderHook(() => useProviderBootstrap(), {
      wrapper: ({ children }: { children: ReactNode }) => <ApiProvider value={api}>{children}</ApiProvider>,
    });
    await waitFor(() => expect(api.getProviderBootstrap).toHaveBeenCalledOnce());
    expect(result.current).toBeNull();
  });
});
