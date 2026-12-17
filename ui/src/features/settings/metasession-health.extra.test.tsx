import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { MetaHealth, MetaPoolStat, MetaPoolsStatus } from '../../lib/types.js';
import { resetMetasessionHealth } from '../../hooks/use-metasession-health.js';
import { CliLoginModal, MetasessionHealthBanner, MetasessionHealthPanel, MetasessionPoolMap } from './metasession-health.js';

vi.mock('../github/github-signin.js', () => ({
  GithubSignInModal: ({ onClose, onAuthenticated }: { onClose: () => void; onAuthenticated: () => void }) => (
    <div role="dialog" aria-label="GitHub sign-in">
      <button type="button" onClick={onClose}>Close GitHub sign-in</button>
      <button type="button" onClick={onAuthenticated}>Finish GitHub sign-in</button>
    </div>
  ),
}));

afterEach(() => {
  resetMetasessionHealth();
  delete (window as unknown as { desktop?: unknown }).desktop;
});

const health = (overrides: Partial<MetaHealth> = {}): MetaHealth => ({
  state: 'needs-action', since: 0, message: 'Metasessions cannot sign in.', actions: ['sign-in-github', 'open-cli-login', 'retry'],
  activeSource: 'ide-token', pinnedSource: 'auto', rememberedSource: null,
  incidents: [{ id: 'i1', kind: 'auth', summary: 'Still failing', trigger: 'auto', openedAt: 0, attempts: [] }],
  ...overrides,
});
const pools = (h?: MetaHealth): MetaPoolsStatus => ({ enabled: true, availability: { state: 'running', providerId: 'copilot', message: '' }, ...(h ? { health: h } : {}) });

function api(overrides: Record<string, unknown> = {}) {
  return {
    recoverMetaPool: vi.fn().mockResolvedValue(pools()),
    restartMetaPool: vi.fn().mockResolvedValue(pools()),
    getMetaPools: vi.fn().mockResolvedValue(pools(health())),
    ...overrides,
  } as unknown as ApiClient & Record<string, ReturnType<typeof vi.fn>>;
}

describe('MetasessionHealthPanel sign-in and recovery details', () => {
  it('retries after GitHub sign-in and can dismiss either sign-in dialog', async () => {
    const client = api();
    render(<ApiProvider value={client}><MetasessionHealthPanel health={health()} providerId="copilot" onChanged={vi.fn()} /></ApiProvider>);
    expect(screen.getByText('Still failing').closest('li')).toHaveClass('is-open');
    expect(screen.getByText(/· open$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to GitHub' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close GitHub sign-in' }));
    expect(screen.queryByRole('dialog', { name: 'GitHub sign-in' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to GitHub' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish GitHub sign-in' }));
    await waitFor(() => expect(client.recoverMetaPool).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to the CLI' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Sign in to the CLI' })).toBeNull());
  });

  it('does not start a second recovery while one is running and reports non-Error failures', async () => {
    let finish!: (value: unknown) => void;
    const recoverMetaPool = vi.fn()
      .mockReturnValueOnce(new Promise((_resolve, reject) => { finish = reject; }))
      .mockResolvedValue(pools());
    render(<ApiProvider value={api({ recoverMetaPool })}><MetasessionHealthPanel health={health()} providerId="copilot" onChanged={vi.fn()} /></ApiProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to the CLI' }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry now' }));
    fireEvent.click(screen.getByRole('button', { name: 'I’ve signed in — retry' }));
    expect(recoverMetaPool).toHaveBeenCalledOnce();
    await act(async () => { finish('pool unavailable'); });
    expect(screen.getByText('pool unavailable')).toBeInTheDocument();
  });

  it('shows a spinner while recovering and retries from the inline banner', async () => {
    const client = api({ getMetaPools: vi.fn().mockResolvedValue(pools(health({ state: 'recovering', actions: ['retry'] }))) });
    render(<ApiProvider value={client}><MetasessionHealthBanner /></ApiProvider>);
    expect(await screen.findByRole('status', { name: 'Recovering', hidden: true })).toBeInTheDocument();
    const polls = vi.mocked(client.getMetaPools).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Retry now' }));
    await waitFor(() => expect(vi.mocked(client.getMetaPools).mock.calls.length).toBeGreaterThan(polls));
  });
});

describe('Metasession sign-in copy and large pools', () => {
  it('confirms a copied CLI login command', async () => {
    (window as unknown as { desktop: unknown }).desktop = { copyText: vi.fn().mockResolvedValue({ ok: true }) };
    render(<CliLoginModal providerId="copilot" onClose={vi.fn()} onDone={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Copy copilot' });
    const before = button.innerHTML;
    await act(async () => { fireEvent.click(button); });
    expect(button.innerHTML).not.toBe(before);
  });

  it('widens the ring for more than eight sessions and counts repeated services', () => {
    const session = (id: string) => ({
      id, state: 'busy' as const, served: 1, startedAt: 0, lastActiveAt: null, inputTokens: 0, outputTokens: 0, history: [],
      live: { purpose: 'general', label: 'Review board · security', prompt: 'p', response: '', startedAt: 0 },
    });
    const pool = {
      size: 9, suggestedSize: 9, live: 9, idle: 0, busy: 9, ready: true, served: 9, held: true,
      sessions: Array.from({ length: 9 }, (_, index) => session(`s${index}`)),
    } as MetaPoolStat;
    render(<MetasessionPoolMap pool={pool} onSelect={vi.fn()} />);
    expect(screen.getByRole('list', { name: 'Services using metasessions now' })).toHaveTextContent('Review board ×9');
  });
});
