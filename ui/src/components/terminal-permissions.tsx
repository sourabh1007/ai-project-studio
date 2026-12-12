import { useEffect, useRef, useState } from 'react';
import { createApiClient } from '../lib/api.js';
import { Button, ErrorText, Modal } from './ui.js';

type Status = Awaited<ReturnType<ReturnType<typeof createApiClient>['getTerminalPermission']>>;

export function TerminalPermissions({ sessionId, onChanged }: {
  sessionId: string;
  onChanged(): void;
}) {
  const [api] = useState(() => createApiClient());
  const [status, setStatus] = useState<Status | null>(null);
  const [open, setOpen] = useState(false);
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
  async function change(mode: 'standard' | 'administrator') {
    if (pendingRef.current || !status?.supported) return;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    try {
      const next = await api.setTerminalPermission(sessionId, mode);
      setStatus(next);
      setOpen(false);
      onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }
  return <>
    <button type="button" className="terminal-permission-control"
      title={administrator ? 'This session has administrator access' : 'Change OS permissions for this session only'}
      onClick={() => setOpen(true)}>
      {administrator ? 'Administrator session' : 'Session permissions'}
    </button>
    {open && <Modal title="Session permissions" onClose={() => { if (!pending) setOpen(false); }} size="md">
      <p>Current permission: <strong>{administrator ? 'Administrator' : status ? 'Standard' : 'Checking...'}</strong>.</p>
      <p>Changing permissions restarts only this session&apos;s CLI. Running commands are interrupted and unsent input is not replayed. The app and other sessions are not elevated.</p>
      <p>Administrator access lets this session and its tools change protected system files and settings. Windows will ask for UAC approval. Studio never collects your Windows password.</p>
      {status?.needsConsent && <p>The previous administrator process ended. Approve a new UAC request to run it again.</p>}
      {status && !status.supported && <p>{status.reason}</p>}
      {pending && <p role="status">Waiting for Windows approval and session restart. Cancelling UAC keeps the current terminal.</p>}
      <ErrorText error={error} />
      <div className="modal-actions">
        <Button variant="secondary" disabled={pending} onClick={() => setOpen(false)}>Cancel</Button>
        {administrator && status?.needsConsent && <Button
          disabled={!status.supported || pending || status.switching} onClick={() => void change('administrator')}>
          Run this session as administrator
        </Button>}
        <Button disabled={!status?.supported || pending || status.switching}
          onClick={() => void change(administrator ? 'standard' : 'administrator')}>
          {administrator ? 'Switch to standard permissions' : 'Run this session as administrator'}
        </Button>
      </div>
    </Modal>}
  </>;
}
