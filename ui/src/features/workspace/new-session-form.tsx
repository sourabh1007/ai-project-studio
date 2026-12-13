import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useApi } from '../../app/api-context.js';
import { useAsync } from '../../hooks/use-async.js';
import type { Session } from '../../lib/types.js';
import { installedProviders } from '../../lib/providers.js';
import { Button, ErrorText } from '../../components/ui.js';
import { withOperationKey } from '../../lib/operation-keys.js';
import { ProviderPicker } from '../../components/provider-picker.js';
import { ApiError } from '../../lib/api.js';
import { PROVIDER_CHANGED } from '../../lib/provider-selection.js';
import { CliSelector } from '../bootstrap/cli-selector.js';
import { GithubSignInModal } from '../github/github-signin.js';
import { GITHUB_AUTH_CHANGED_EVENT } from '../../hooks/use-github-identity.js';
import { announceTerminalPermission } from '../../components/terminal-permissions.js';

/**
 * Compact form to launch a new interactive Session under a Feature: pick a
 * provider (fetched, never hardcoded), then create a terminal session record
 * the workspace opens as a live CLI. The model is chosen inside the shell, so
 * it is intentionally not surfaced here.
 */
export function NewSessionForm({
  featureId,
  onCreated,
  onCancel,
}: {
  featureId: string;
  onCreated: (session: Session) => void;
  onCancel: () => void;
}) {
  const api = useApi();
  const bootstrap = useAsync(() => api.getProviderBootstrap(), []);
  const accounts = useAsync(() => api.listGithubAccounts(), []);
  const available = useMemo(
    () => bootstrap.loading || bootstrap.error || bootstrap.data?.selectionRequired === true
      ? [] : installedProviders(bootstrap.data?.providers ?? [])
      .filter((provider) => provider.id === bootstrap.data?.defaultProvider),
    [bootstrap.loading, bootstrap.error, bootstrap.data],
  );
  const [providerId, setProviderId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [starting, setStarting] = useState(false);
  const [administrator, setAdministrator] = useState(false);
  const [createdSession, setCreatedSession] = useState<Session | null>(null);
  const [choosingCli, setChoosingCli] = useState(false);
  const [githubAccount, setGithubAccount] = useState('');
  const [addingAccount, setAddingAccount] = useState(false);
  const startingRef = useRef(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const promptId = useId();
  const accountId = useId();
  // Deliver a session created after unmount/cancel to the latest host callback.
  const onCreatedRef = useRef(onCreated);
  onCreatedRef.current = onCreated;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    promptRef.current?.focus();
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [error, setError] = useState<string | null>(null);
  const accountAvailable = !githubAccount || (!accounts.loading && !accounts.error
    && accounts.data?.some((account) => account.login === githubAccount));
  const providerAvailable = available.some((provider) => provider.id === providerId);
  const canCreate = providerAvailable && accountAvailable;

  useEffect(() => {
    setProviderId(createdSession?.provider ?? available[0]?.id ?? '');
  }, [available, createdSession]);

  useEffect(() => {
    const refresh = () => { bootstrap.reload(); accounts.reload(); };
    window.addEventListener(PROVIDER_CHANGED, bootstrap.reload);
    window.addEventListener(GITHUB_AUTH_CHANGED_EVENT, accounts.reload);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener(PROVIDER_CHANGED, bootstrap.reload);
      window.removeEventListener(GITHUB_AUTH_CHANGED_EVENT, accounts.reload);
      window.removeEventListener('focus', refresh);
    };
  }, [bootstrap.reload, accounts.reload]);

  async function create() {
    if (startingRef.current || !canCreate) return;
    startingRef.current = true;
    setStarting(true);
    setError(null);
    const initialPrompt = prompt.trim();
    try {
      const current = await api.getProviderBootstrap();
      if (!mountedRef.current) return;
      bootstrap.updateData(current);
      if (current.selectionRequired === true) {
        setError('Choose an active CLI provider before starting work. Your prompt and administrator choice have been kept.');
        return;
      }
      if (current.defaultProvider !== providerId
        || !current.providers.some((provider) => provider.id === providerId && provider.installed)) {
        setError('The active CLI changed or is no longer available. Review the CLI selection and open the session again.');
        return;
      }
      const input = {
        providerId,
        kind: 'dev' as const,
        ...(githubAccount ? { githubAccount } : {}),
        ...(initialPrompt ? { prompt: initialPrompt } : {}),
      };
      const session = createdSession ?? await withOperationKey(`session.create:${featureId}`, input, 'session', (operation) =>
        api.createTerminalSession(featureId, input, operation),
      );
      if (administrator) {
        setCreatedSession(session);
        announceTerminalPermission(session.id, await api.setTerminalPermission(session.id, 'administrator'));
      }
      onCreatedRef.current(session);
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : String(err));
        if (err instanceof ApiError
          && (err.code === 'provider_selection_required' || err.code === 'provider_inactive')) {
          bootstrap.reload();
        }
        if (err instanceof ApiError && err.code === 'github_account_signed_out') accounts.reload();
      }
    } finally {
      startingRef.current = false;
      if (mountedRef.current) setStarting(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (choosingCli || addingAccount) return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      if (!event.repeat) void create();
    } else if (event.key === 'Escape' && !event.defaultPrevented && !starting && prompt.length === 0) {
      event.preventDefault();
      onCancel();
    }
  }

  return (
    <div className="new-session glass" onKeyDown={onKeyDown}>
      <div className="new-session-title">New session</div>
      <ProviderPicker
        providers={createdSession ? [{ id: createdSession.provider, installed: providerAvailable }] : available}
        value={providerId}
        onChange={(id) => { if (!starting && !createdSession) setProviderId(id); }}
      />
      <Button variant="ghost" disabled={starting} onClick={() => setChoosingCli(true)}>
        Choose active CLI
      </Button>
      {choosingCli && <CliSelector resumeSession={false} onClose={() => {
        setChoosingCli(false);
        setError(null);
        bootstrap.reload();
      }} />}
      <label className="field" htmlFor={accountId}>
        <span>GitHub account for this session</span>
        <select id={accountId} className="select" value={githubAccount} aria-describedby={`${accountId}-hint`}
          disabled={starting || createdSession !== null || accounts.loading}
          onChange={(event) => setGithubAccount(event.target.value)}>
          <option value="">CLI/default credentials</option>
          {accounts.data?.map((account) => <option key={account.login} value={account.login}>
            {account.login}{account.active ? ' (gh default)' : ''}
          </option>)}
          {githubAccount && !accounts.data?.some((account) => account.login === githubAccount)
            && <option value={githubAccount}>{githubAccount} (not currently available)</option>}
        </select>
      </label>
      <p className="field-hint" id={`${accountId}-hint`}>Only this session's GitHub tools and Git use this account. CLI-specific sign-in or company SSO may still be required.</p>
      <div className="new-session-actions">
        <Button variant="ghost" disabled={starting} onClick={() => setAddingAccount(true)}>Add GitHub account</Button>
        <Button variant="ghost" disabled={starting || accounts.loading} onClick={accounts.reload}>Refresh GitHub accounts</Button>
      </div>
      {accounts.error && <p>Saved GitHub accounts could not be checked. Refresh accounts to retry; CLI/default credentials remain available.</p>}
      {githubAccount && !accountAvailable && !accounts.loading && <p>Add or recheck {githubAccount} before opening this session.
        {createdSession ? ' This existing session keeps its account choice.' : ' Or explicitly choose CLI/default credentials.'}</p>}
      {addingAccount && <GithubSignInModal onClose={() => setAddingAccount(false)} onAuthenticated={() => {
        setAddingAccount(false);
        window.dispatchEvent(new Event(GITHUB_AUTH_CHANGED_EVENT));
      }} />}
      <label className="field" htmlFor={promptId}>
        <span>Initial prompt (optional)</span>
        <textarea
          id={promptId}
          ref={promptRef}
          className="session-prompt-input"
          rows={3}
          value={prompt}
          readOnly={starting || createdSession !== null}
          placeholder="Sent to the session when it opens. Ctrl/Cmd+Enter to open."
          onChange={(event) => setPrompt(event.target.value)}
        />
      </label>
      <label className="field">
        <span><input type="checkbox" checked={administrator} disabled={starting || createdSession !== null}
          onChange={(event) => setAdministrator(event.target.checked)} /> Run as administrator (Windows, this session only)</span>
      </label>
      {administrator && <p>Windows will ask for UAC approval before this session starts. Its tools will have administrator access; the app and other sessions remain unchanged.</p>}
      {createdSession && error && <p>The session record was created but administrator launch did not complete. Retry reuses that session; Cancel leaves its record in the workspace.</p>}
      {createdSession && !providerAvailable && !bootstrap.loading && <p>This session belongs to {createdSession.provider}. Choose it as the active CLI before retrying administrator launch.</p>}
      <ErrorText error={bootstrap.error ?? error} />
      {!bootstrap.loading && !bootstrap.error && available.length === 0 && <p>Select and install an active CLI in Settings → CLI before creating a session.</p>}
      <div className="new-session-actions">
        <Button variant="ghost" onClick={onCancel} disabled={starting}>
          Cancel
        </Button>
        <Button onClick={create} disabled={starting || !canCreate}>
          {starting ? 'Opening…' : 'Open session'}
        </Button>
      </div>
    </div>
  );
}
