import { useVisibleInterval } from '../hooks/use-visible-interval.js';
import { useEffect, useRef, useState } from 'react';
import { createApiClient, type ApiClient } from '../lib/api.js';
import { Button, ErrorText, Modal } from './ui.js';
import { AdministratorIcon } from './icons.js';

type Status = Awaited<ReturnType<ReturnType<typeof createApiClient>['getTerminalPermission']>>;
type PermissionClient = Pick<ApiClient, 'getTerminalPermission' | 'setTerminalPermission'>;
export const TERMINAL_PERMISSION_CHANGED = 'studio:terminal-permission-changed';
type PermissionChange = { sessionId: string; status: Status };
const permissionReads = new WeakMap<PermissionClient, Map<string, Promise<Status>>>();

export function announceTerminalPermission(sessionId: string, status: Status): void {
  window.dispatchEvent(new CustomEvent<PermissionChange>(TERMINAL_PERMISSION_CHANGED, { detail: { sessionId, status } }));
}

function readPermission(client: PermissionClient, sessionId: string): Promise<Status> {
  let reads = permissionReads.get(client);
  if (!reads) { reads = new Map(); permissionReads.set(client, reads); }
  const existing = reads.get(sessionId);
  if (existing) return existing;
  const requests = reads;
  const request = Promise.resolve().then(() => client.getTerminalPermission(sessionId)).finally(() => {
    if (requests.get(sessionId) === request) requests.delete(sessionId);
  });
  reads.set(sessionId, request);
  return request;
}

export function SessionPermissionIcon({ sessionId, sessionStatus, client }: {
  sessionId: string;
  sessionStatus: string;
  client: PermissionClient;
}) {
  const [status, setStatus] = useState<Status | null>(null);
  const refreshRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    let active = true;
    let revision = 0;
    setStatus(null);
    const refresh = () => {
      const expected = ++revision;
      void readPermission(client, sessionId).then(
        (value) => { if (active && expected === revision) setStatus(value); },
        () => { if (active && expected === revision) setStatus(null); },
      );
    };
    const changed = (event: Event) => {
      const { detail } = event as CustomEvent<PermissionChange>;
      if (detail?.sessionId !== sessionId) return;
      revision++;
      permissionReads.get(client)?.delete(sessionId);
      setStatus(detail.status);
    };
    refresh();
    refreshRef.current = refresh;
    window.addEventListener('focus', refresh);
    window.addEventListener(TERMINAL_PERMISSION_CHANGED, changed);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
      window.removeEventListener(TERMINAL_PERMISSION_CHANGED, changed);
    };
  }, [client, sessionId, sessionStatus]);
  useVisibleInterval(() => refreshRef.current!(), sessionStatus === 'running' || sessionStatus === 'created' ? 30_000 : null);
  if (status?.mode !== 'administrator' || status.needsConsent || status.switching) return null;
  return <span className="session-administrator-icon" role="img" aria-label="Administrator session"
    title="Administrator session: this terminal and its tools have administrator access">
    <AdministratorIcon size={14} />
  </span>;
}

export function TerminalPermissions({ sessionId, onChanged, client, dialogOnly = false, onClose }: {
  sessionId: string;
  onChanged(): void;
  client?: PermissionClient;
  dialogOnly?: boolean;
  onClose?(): void;
}) {
  const [api] = useState(() => client ?? createApiClient());
  const [status, setStatus] = useState<Status | null>(null);
  const [open, setOpen] = useState(dialogOnly);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setStatus(null);
    setError(null);
    void api.getTerminalPermission(sessionId).then(
      (value) => { if (active) setStatus(value); },
      () => { if (active) setError('Could not check session permissions. Close and reopen this dialog to retry.'); },
    );
    return () => { active = false; };
  }, [api, sessionId, open]);
  const administrator = status?.mode === 'administrator';
  function close() {
    if (pendingRef.current) return;
    setOpen(false);
    onClose?.();
  }
  async function change(mode: 'standard' | 'administrator') {
    // The actions that call this are disabled while pending and until a
    // supported status loads.
    pendingRef.current = true;
    setPending(true);
    setError(null);
    try {
      const next = await api.setTerminalPermission(sessionId, mode);
      setStatus(next);
      announceTerminalPermission(sessionId, next);
      setOpen(false);
      onClose?.();
      onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }
  return <>
    {!dialogOnly && <button type="button" className="terminal-permission-control"
      title={administrator ? 'This session has administrator access' : 'Change OS permissions for this session only'}
      onClick={() => setOpen(true)}>
      {administrator ? 'Administrator session' : 'Session permissions'}
    </button>}
    {open && <Modal title="Session permissions" onClose={close} size="md">
      <p>Current permission: <strong>{administrator ? 'Administrator' : status ? 'Standard' : 'Checking...'}</strong>.</p>
      <p>Changing permissions restarts only this session&apos;s CLI. Running commands are interrupted and unsent input is not replayed. The app and other sessions are not elevated.</p>
      <p>Administrator access lets this session and its tools change protected system files and settings. Windows will ask for UAC approval. Studio never collects your Windows password.</p>
      {status?.needsConsent && <p>The previous administrator process ended. Approve a new UAC request to run it again.</p>}
      {status && !status.supported && <p>{status.reason}</p>}
      {pending && <p role="status">Waiting for Windows approval and session restart. Cancelling UAC keeps the current terminal.</p>}
      <ErrorText error={error} />
      <div className="modal-actions">
        <Button variant="secondary" disabled={pending} onClick={close}>Cancel</Button>
        {dialogOnly ? <Button disabled={!status?.supported || pending || status.switching}
          onClick={() => void change('administrator')}>Reopen as administrator</Button> : <>
        {administrator && status?.needsConsent && <Button
          disabled={!status.supported || pending || status.switching} onClick={() => void change('administrator')}>
          Run this session as administrator
        </Button>}
        <Button disabled={!status?.supported || pending || status.switching}
          onClick={() => void change(administrator ? 'standard' : 'administrator')}>
          {administrator ? 'Switch to standard permissions' : 'Run this session as administrator'}
        </Button>
        </>}
      </div>
    </Modal>}
  </>;
}
