import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { DeviceCodeStart, GithubStatus } from '../../lib/types.js';
import { GithubStatusBadge } from './github-status.js';

const startCode: DeviceCodeStart = {
  userCode: 'ABCD-1234',
  verificationUri: 'https://github.com/login/device',
  deviceCode: 'dev-code-1',
  interval: 5,
  expiresIn: 900,
};

function makeClient(overrides: Partial<ApiClient>): ApiClient {
  return {
    getGithubStatus: vi
      .fn<() => Promise<GithubStatus>>()
      .mockResolvedValue({ authenticated: false } as GithubStatus),
    githubSignOut: vi.fn().mockResolvedValue({ authenticated: false }),
    listGithubAccounts: vi.fn().mockResolvedValue([]),
    githubSignInStart: vi.fn().mockResolvedValue(startCode),
    githubSignInPoll: vi.fn().mockResolvedValue({ status: 'pending' }),
    ...overrides,
  } as unknown as ApiClient;
}

function renderBadge(client: ApiClient) {
  return render(
    <ApiProvider value={client}>
      <GithubStatusBadge />
    </ApiProvider>,
  );
}

describe('GithubStatusBadge', () => {
  it('shows the signed-in login and a sign-out button', async () => {
    const client = makeClient({
      getGithubStatus: vi
        .fn<() => Promise<GithubStatus>>()
        .mockResolvedValue({ authenticated: true, login: 'octocat' } as GithubStatus),
    });
    renderBadge(client);
    expect(await screen.findByText('GitHub · octocat')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add account' })).toBeEnabled();
  });

  it('keeps saved account management collapsed with compact, account-specific actions', async () => {
    const login = 'a-long-saved-github-account';
    const client = makeClient({
      getGithubStatus: vi.fn().mockResolvedValue({ authenticated: true, login }),
      listGithubAccounts: vi.fn().mockResolvedValue([{ login, active: true }]),
    });
    renderBadge(client);
    await screen.findByText(`GitHub · ${login}`);
    const manage = screen.getByRole('button', { name: 'Manage GitHub accounts' });
    expect(manage).toHaveTextContent('Manage accounts');
    expect(manage).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: 'Saved GitHub accounts' })).toBeNull();
    expect(client.listGithubAccounts).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(manage); });
    const signOut = await screen.findByRole('button', { name: `Sign out ${login}` });
    expect(signOut).toHaveTextContent('Sign out');
    expect(screen.getByText(`${login} (default)`)).toHaveAttribute('title', `${login} (GitHub CLI default)`);
    await act(async () => { fireEvent.click(manage); });
    expect(screen.queryByRole('region', { name: 'Saved GitHub accounts' })).toBeNull();
    expect(client.githubSignOut).not.toHaveBeenCalled();
  });

  it('signs out and re-checks status', async () => {
    const getGithubStatus = vi
      .fn<() => Promise<GithubStatus>>()
      .mockResolvedValue({ authenticated: true, login: 'octocat' } as GithubStatus);
    const githubSignOut = vi.fn().mockResolvedValue({ authenticated: false });
    const client = makeClient({ getGithubStatus, githubSignOut });
    renderBadge(client);

    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(githubSignOut).toHaveBeenCalledTimes(1));
    expect(githubSignOut).toHaveBeenCalledWith('octocat');
    // Reload re-queries the status after signing out.
    await waitFor(() =>
      expect(getGithubStatus.mock.calls.length).toBeGreaterThan(1),
    );
  });

  it('manages both saved accounts and signs out only the selected account', async () => {
    const listGithubAccounts = vi.fn().mockResolvedValue([
      { login: 'personal', active: true }, { login: 'work_company', active: false },
    ]);
    const githubSignOut = vi.fn(async () => {
      listGithubAccounts.mockResolvedValue([{ login: 'personal', active: true }]);
      return { authenticated: true, login: 'personal' };
    });
    renderBadge(makeClient({
      getGithubStatus: vi.fn().mockResolvedValue({ authenticated: true, login: 'personal' }),
      listGithubAccounts, githubSignOut,
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Manage GitHub accounts' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out work_company' }));
    await waitFor(() => expect(githubSignOut).toHaveBeenCalledWith('work_company'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Sign out work_company' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Sign out personal' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([false, true])('opens the device-code flow without requiring logout (already signed in: %s)', async (authenticated) => {
    const client = makeClient({
      getGithubStatus: vi
        .fn<() => Promise<GithubStatus>>()
        .mockResolvedValue({ authenticated, login: authenticated ? 'personal' : null }),
    });
    vi.spyOn(window, 'open').mockReturnValue(null);
    renderBadge(client);

    fireEvent.click(await screen.findByRole('button', { name: authenticated ? 'Add account' : 'Sign in' }));
    expect(
      await screen.findByRole('heading', { name: 'Sign in to GitHub' }),
    ).toBeTruthy();
    expect(client.githubSignInStart).toHaveBeenCalledTimes(1);
    expect(client.githubSignOut).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('preserves the signed-in account during an unavailable check instead of requesting sign-in again', async () => {
    const getGithubStatus = vi.fn<() => Promise<GithubStatus>>()
      .mockResolvedValueOnce({ authenticated: true, login: 'octocat' })
      .mockRejectedValueOnce(new Error('Stored credentials could not be checked.'));
    const client = makeClient({ getGithubStatus });
    renderBadge(client);
    const recheck = await screen.findByRole('button', { name: /GitHub · octocat/ });
    await waitFor(() => expect(recheck).toBeEnabled());
    fireEvent.click(recheck);
    expect(await screen.findByRole('alert')).toHaveTextContent('Stored credentials could not be checked.');
    expect(screen.getByText('GitHub · octocat')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    expect(client.githubSignInStart).not.toHaveBeenCalled();
  });

  it('retries an unknown account check without starting an unnecessary device flow', async () => {
    const getGithubStatus = vi.fn<() => Promise<GithubStatus>>()
      .mockRejectedValueOnce(new Error('Keyring unavailable.'))
      .mockResolvedValueOnce({ authenticated: true, login: 'octocat' });
    const client = makeClient({ getGithubStatus });
    renderBadge(client);
    const retry = await screen.findByRole('button', { name: 'GitHub · status unavailable' });
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    fireEvent.click(retry);
    expect(await screen.findByText('GitHub · octocat')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(client.githubSignInStart).not.toHaveBeenCalled();
  });

  it.each([true, false])('surfaces an incomplete sign-out without an unhandled rejection (rejected: %s)', async (rejected) => {
    const githubSignOut = rejected
      ? vi.fn().mockRejectedValue(new Error('Sign-out unavailable.'))
      : vi.fn().mockResolvedValue({ authenticated: true, login: 'octocat' });
    const client = makeClient({
      getGithubStatus: vi.fn().mockResolvedValue({ authenticated: true, login: 'octocat' }),
      githubSignOut,
    });
    renderBadge(client);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(rejected ? 'Sign-out unavailable.' : 'sign-out did not complete');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sign out' })).toBeEnabled());
  });

  it('labels a signed-in status without a login and reports account-list failures', async () => {
    const client = makeClient({
      getGithubStatus: vi.fn().mockResolvedValue({ authenticated: true, login: null }),
      listGithubAccounts: vi.fn().mockRejectedValue(new Error('Accounts unavailable.')),
    });
    renderBadge(client);
    expect(await screen.findByText('GitHub · signed in')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Manage GitHub accounts' }));
    expect(await screen.findByText('Accounts unavailable.')).toBeTruthy();
  });

  it('uses a generic message when sign-out fails unexpectedly', async () => {
    const client = makeClient({
      getGithubStatus: vi.fn().mockResolvedValue({ authenticated: true, login: 'octocat' }),
      githubSignOut: vi.fn().mockRejectedValue('nope'),
    });
    renderBadge(client);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('GitHub sign-out failed.');
  });

  it('closes the sign-in dialog when dismissed or after signing in, then re-checks status', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    const getGithubStatus = vi.fn().mockResolvedValue({ authenticated: false, login: null });
    const client = makeClient({ getGithubStatus, githubSignInStart: vi.fn().mockResolvedValue({ ...startCode, interval: 0.01 }),
      githubSignInPoll: vi.fn().mockResolvedValue({ status: 'success' }) });
    renderBadge(client);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    fireEvent.keyDown(await screen.findByRole('dialog', { name: 'Sign in to GitHub' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const calls = getGithubStatus.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 3000 });
    await waitFor(() => expect(getGithubStatus.mock.calls.length).toBeGreaterThan(calls));
    vi.restoreAllMocks();
  });
});
