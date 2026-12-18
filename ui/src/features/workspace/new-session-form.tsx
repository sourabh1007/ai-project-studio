import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useApi } from '../../app/api-context.js';
import { loadProviderBootstrap } from '../../hooks/use-provider-bootstrap.js';
import { useAsync } from '../../hooks/use-async.js';
import type { Session } from '../../lib/types.js';
import { installedProviders } from '../../lib/providers.js';
import { Button, ErrorText } from '../../components/ui.js';
import { withOperationKey } from '../../lib/operation-keys.js';
import { ApiError } from '../../lib/api.js';
import { PROVIDER_CHANGED } from '../../lib/provider-selection.js';
import { announceTerminalPermission } from '../../components/terminal-permissions.js';
import { AdministratorIcon, CloseIcon, PlayIcon, ProviderIcon, SessionIcon, WarningIcon } from '../../components/icons.js';
import { Spinner } from '../../components/loading.js';
import { providerLabel } from '../../lib/meta-model.js';

/**
 * Launches the active CLI; provider selection and account management belong in Settings.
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
  // The first load may reuse a fresh shared bootstrap; reloads (focus, rejection, CLI change) always refetch.
  const bootstrapLoads = useRef(0);
  const bootstrap = useAsync(() => loadProviderBootstrap(api, { force: bootstrapLoads.current++ > 0 }), []);
  const available = useMemo(
    () => bootstrap.loading || bootstrap.error || bootstrap.data?.selectionRequired === true
      ? [] : installedProviders(bootstrap.data?.providers ?? [])
      .filter((provider) => provider.id === bootstrap.data?.defaultProvider),
    [bootstrap.loading, bootstrap.error, bootstrap.data],
  );
  const [prompt, setPrompt] = useState('');
  const [starting, setStarting] = useState(false);
  const [administrator, setAdministrator] = useState(false);
  const [createdSession, setCreatedSession] = useState<Session | null>(null);
  const providerId = createdSession?.provider ?? available[0]?.id ?? '';
  const startingRef = useRef(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const promptId = useId();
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
  const providerAvailable = available.some((provider) => provider.id === providerId);
  const canCreate = providerAvailable;

  useEffect(() => {
    window.addEventListener(PROVIDER_CHANGED, bootstrap.reload);
    window.addEventListener('focus', bootstrap.reload);
    return () => {
      window.removeEventListener(PROVIDER_CHANGED, bootstrap.reload);
      window.removeEventListener('focus', bootstrap.reload);
    };
  }, [bootstrap.reload]);

  async function create() {
    if (startingRef.current || !canCreate) return;
    startingRef.current = true;
    setStarting(true);
    setError(null);
    const initialPrompt = prompt.trim();
    try {
      const current = await loadProviderBootstrap(api, { force: true });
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
      }
    } finally {
      startingRef.current = false;
      if (mountedRef.current) setStarting(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      if (!event.repeat) void create();
    } else if (event.key === 'Escape' && !event.defaultPrevented && !starting && prompt.length === 0) {
      event.preventDefault();
      onCancel();
    }
  }

  const cliLabel = providerId ? providerLabel(providerId) : null;
  const shortcut = /mac/i.test(navigator.platform) ? '⌘' : 'Ctrl';
  return (
    <div className="new-session glass" role="group" aria-labelledby={`${promptId}-title`} onKeyDown={onKeyDown}>
      <div className="new-session-head">
        <span className="new-session-badge" aria-hidden><SessionIcon size={14} /></span>
        <div id={`${promptId}-title`} className="new-session-title">New session</div>
        <button type="button" className="new-session-close" aria-label="Close new session" title="Close (Esc)"
          disabled={starting} onClick={onCancel}><CloseIcon size={14} /></button>
      </div>
      {cliLabel ? <span className="new-session-cli" aria-label={`CLI: ${cliLabel}`} title="Uses the active CLI selected in Settings">
        <ProviderIcon providerId={providerId} size={13} />
        <span>{cliLabel}</span>
        <span className="new-session-cli-note">active CLI</span>
      </span> : bootstrap.loading && <span className="new-session-cli is-loading"><Spinner size={12} label="Checking active CLI" showLabel={false} /> Checking CLI…</span>}
      <label className="new-session-field" htmlFor={promptId}>
        <span className="new-session-label">Initial prompt <span className="new-session-optional">optional</span></span>
        <textarea
          id={promptId}
          ref={promptRef}
          className="session-prompt-input"
          rows={3}
          value={prompt}
          readOnly={starting || createdSession !== null}
          placeholder="What should this session work on?"
          aria-describedby={`${promptId}-hint`}
          onChange={(event) => setPrompt(event.target.value)}
        />
        <span id={`${promptId}-hint`} className="new-session-hint">Sent when the session opens. Press <kbd>{shortcut}</kbd>+<kbd>Enter</kbd> to open.</span>
      </label>
      <label className={`new-session-switch${administrator ? ' is-on' : ''}`}>
        <input type="checkbox" className="new-session-switch-input" checked={administrator}
          disabled={starting || createdSession !== null}
          aria-describedby={`${promptId}-admin`}
          onChange={(event) => setAdministrator(event.target.checked)} />
        <span className="new-session-switch-track" aria-hidden><span /></span>
        <span className="new-session-switch-text">
          <span className="new-session-switch-title"><AdministratorIcon size={13} /> Run as administrator</span>
          <span id={`${promptId}-admin`} className="new-session-switch-desc">Windows only · this session only</span>
        </span>
      </label>
      {administrator && <p className="new-session-callout"><WarningIcon size={13} />
        <span>Windows will ask for UAC approval before this session starts. Its tools will have administrator access; the app and other sessions remain unchanged.</span></p>}
      {createdSession && error && <p className="new-session-callout">The session record was created but administrator launch did not complete. Retry reuses that session; Cancel leaves its record in the workspace.</p>}
      {createdSession && !providerAvailable && !bootstrap.loading && <p className="new-session-callout">This session belongs to {createdSession.provider}. Choose it as the active CLI before retrying administrator launch.</p>}
      <ErrorText error={bootstrap.error ?? error} />
      {!bootstrap.loading && !bootstrap.error && available.length === 0 && <p className="new-session-callout">Select and install an active CLI in Settings → CLI before creating a session.</p>}
      <div className="new-session-actions">
        <Button variant="ghost" onClick={onCancel} disabled={starting}>
          Cancel
        </Button>
        <Button onClick={create} disabled={starting || !canCreate}>
          {starting ? <><Spinner size={12} label="Opening session" showLabel={false} /> Opening…</> : <><PlayIcon size={12} /> Open session</>}
        </Button>
      </div>
    </div>
  );
}
