import { startVisibleInterval } from '../../lib/visible-interval.js';
import { useEffect, useState } from 'react';
import { useApi } from '../../app/api-context.js';
import { useAsync } from '../../hooks/use-async.js';
import { Spinner } from '../../components/loading.js';
import { Avatar } from '../../components/avatar.js';
import { SignInIcon, SignOutIcon } from '../../components/icons.js';
import { GITHUB_AUTH_CHANGED_EVENT, githubAvatarUrl } from '../../hooks/use-github-identity.js';
import type { GithubStatus } from '../../lib/types.js';
import { GithubSignInModal } from './github-signin.js';

/**
 * Sidebar badge for the app's default GitHub identity, with management of
 * independently saved native accounts. Sessions can pin a different account.
 *
 * The status is re-checked on an interval and whenever the window regains
 * focus, so a login/logout that happens outside the IDE is reflected without a
 * restart (and a transient failure during startup self-heals).
 */
export function GithubStatusBadge() {
  const api = useApi();
  const [signInOpen, setSignInOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [accountsOpen, setAccountsOpen] = useState(false);
  const accounts = useAsync(() => accountsOpen ? api.listGithubAccounts() : Promise.resolve([]), [accountsOpen]);
  const { data, loading, error, reload } = useAsync<GithubStatus>(
    () => api.getGithubStatus(),
    [],
  );

  useEffect(() => {
    const refresh = () => { reload(); accounts.reload(); };
    const stopPolling = startVisibleInterval(refresh, 30_000);
    window.addEventListener('focus', refresh);
    window.addEventListener(GITHUB_AUTH_CHANGED_EVENT, refresh);
    return () => {
      stopPolling();
      window.removeEventListener('focus', refresh);
      window.removeEventListener(GITHUB_AUTH_CHANGED_EVENT, refresh);
    };
  }, [reload, accounts.reload]);

  const authenticated = data?.authenticated ?? false;
  const state = data ? (authenticated ? 'on' : 'off') : loading ? 'checking' : 'off';

  const signOut = async (login: string) => {
    setSigningOut(true);
    setSignOutError(null);
    try {
      const result = await api.githubSignOut(login);
      if (result.authenticated && result.login === login) setSignOutError('GitHub sign-out did not complete. Retry signing out.');
    } catch (err) {
      setSignOutError(err instanceof Error ? err.message : 'GitHub sign-out failed.');
    } finally {
      setSigningOut(false);
      window.dispatchEvent(new Event(GITHUB_AUTH_CHANGED_EVENT));
    }
  };

  const label =
    error && !data
      ? 'GitHub · status unavailable'
      : state === 'checking'
      ? 'GitHub · checking…'
      : authenticated
        ? `GitHub · ${data?.login ?? 'signed in'}`
        : 'GitHub · sign in required';

  return (
    <div className="gh-status-wrap">
      <div className="gh-status-main">
        <button
          type="button"
          className={`gh-status gh-status-${state}`}
          onClick={reload}
          disabled={loading}
          title={
            error
              ? 'GitHub status could not be checked. Click to retry; existing account state was preserved.'
              : authenticated
              ? 'Default GitHub account for Studio and new unassigned sessions. Click to re-check.'
              : 'Not signed in. Click “Sign in” to authorize this device, or re-check if you signed in elsewhere.'
          }
        >
          {authenticated && data?.login ? (
            <Avatar
              name={data.login}
              avatarUrl={githubAvatarUrl(data.login)}
              size={18}
            />
          ) : (
            <span className="gh-status-dot" aria-hidden="true" />
          )}
          <span className="gh-status-label">{label}</span>
        </button>
        {authenticated && data?.login && (
          <button
            type="button"
            className="az-signin-btn gh-signout-btn"
            onClick={() => void signOut(data.login!)}
            disabled={signingOut}
            title={`Sign out only ${data.login}. Other accounts remain saved; running processes may retain this account's token until restarted.`}
          >
            {signingOut ? <Spinner size={12} label="Signing out" /> : <><SignOutIcon size={12} /> Sign out</>}
          </button>
        )}
      </div>
      <div className="gh-status-actions">
        {authenticated && <button type="button" className="az-signin-btn gh-signin-btn"
          disabled={signingOut} onClick={() => setSignInOpen(true)}>
          <SignInIcon size={12} /> Add account
        </button>}
        <button type="button" className="az-signin-btn" aria-expanded={accountsOpen}
          aria-label="Manage GitHub accounts"
          onClick={() => setAccountsOpen((open) => !open)}>Manage accounts</button>
        {!authenticated && !error && state !== 'checking' && (
          <button
            type="button"
            className="az-signin-btn gh-signin-btn"
            onClick={() => setSignInOpen(true)}
            title="Sign in to GitHub on this device"
          >
            <SignInIcon size={12} /> Sign in
          </button>
        )}
      </div>
      {accountsOpen && <section className="gh-accounts" aria-label="Saved GitHub accounts">
        <p>Adding an account may change the GitHub CLI default. Existing sessions with an explicitly assigned account keep that account.</p>
        {accounts.loading && <Spinner size={12} label="Checking GitHub accounts" />}
        {accounts.data?.map((account) => <div className="gh-account-row" key={account.login}>
          <span title={`${account.login}${account.active ? ' (GitHub CLI default)' : ''}`}>{account.login}{account.active ? ' (default)' : ''}</span>
          <button type="button" className="az-signin-btn" disabled={signingOut}
            aria-label={`Sign out ${account.login}`}
            title="Removes only this saved account. Its sessions require signing in again before restarting."
            onClick={() => void signOut(account.login)}><SignOutIcon size={12} /> Sign out</button>
        </div>)}
        {!accounts.loading && !accounts.error && accounts.data?.length === 0 && <p>No saved GitHub accounts.</p>}
        {accounts.error && <p role="alert">{accounts.error}</p>}
        <button type="button" className="az-signin-btn" disabled={accounts.loading} onClick={accounts.reload}>Refresh accounts</button>
      </section>}
      {signInOpen && (
        <GithubSignInModal
          onClose={() => setSignInOpen(false)}
          onAuthenticated={() => {
            setSignInOpen(false);
            window.dispatchEvent(new Event(GITHUB_AUTH_CHANGED_EVENT));
          }}
        />
      )}
      {(signOutError || error) && <p className="az-signin-error" role="alert">{signOutError || error}</p>}
    </div>
  );
}
