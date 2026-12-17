import { useEffect, useRef, useState } from 'react';
import { Button, ErrorText, Modal } from './ui.js';
import { AiIcon, CopyIcon } from './icons.js';
import { Spinner } from './loading.js';
import { copyText } from '../hooks/clipboard-write.js';

/**
 * Rewrites the console draft with AI. The draft read from the CLI's input line
 * is a best-effort copy, so it stays editable; nothing is sent to the session
 * until the user inserts the result and presses Enter in the console.
 */
export function PromptImproveDialog({ initialDraft, improve, onInsert, onClose }: {
  initialDraft: string;
  improve: (draft: string) => Promise<string>;
  /** Replaces the CLI input line with the text; returns false when it could not. */
  onInsert: (text: string) => boolean;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(initialDraft);
  const [improved, setImproved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const generation = useRef(0);
  useEffect(() => () => { generation.current += 1; }, []);

  const run = async () => {
    if (busy || !draft.trim()) return;
    const request = ++generation.current;
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const text = await improve(draft);
      if (request === generation.current) setImproved(text);
    } catch (cause) {
      if (request === generation.current) {
        setError(cause instanceof Error && cause.message ? cause.message : 'The prompt could not be improved. Retry, or edit it yourself.');
      }
    } finally {
      if (request === generation.current) setBusy(false);
    }
  };

  return (
    <Modal title="Improve prompt" onClose={onClose} size="md" className="prompt-improve">
      <div className="prompt-improve-body">
        <label className="prompt-improve-field">
          <span>Your prompt</span>
          <textarea className="input" rows={4} value={draft} maxLength={8000} autoFocus={!initialDraft}
            placeholder="Type or paste the prompt you want to send"
            onChange={(event) => { setDraft(event.target.value); setImproved(null); }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void run(); }
            }} />
        </label>
        {busy && <div className="prompt-improve-working" role="status"><Spinner size={13} label="Improving prompt" showLabel={false} /> Improving…</div>}
        {improved !== null && <label className="prompt-improve-field is-result">
          <span><AiIcon size={13} /> Improved prompt</span>
          <textarea className="input" rows={7} value={improved} autoFocus
            onChange={(event) => setImproved(event.target.value)} />
        </label>}
        <ErrorText error={error} />
        <p className="prompt-improve-note">
          Sent to the configured AI without tools. <strong>Insert</strong> replaces the console input line; nothing runs until you press Enter in the console.
        </p>
      </div>
      <div className="prompt-improve-actions">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        {improved !== null && <Button variant="secondary" ariaLabel="Copy improved prompt" onClick={() => {
          void copyText(improved).then((result) => setCopied(result.ok)).catch(() => setCopied(false));
        }}><CopyIcon size={13} /> {copied ? 'Copied' : 'Copy'}</Button>}
        {improved === null
          ? <Button onClick={() => void run()} disabled={busy || !draft.trim()}><AiIcon size={13} /> Improve</Button>
          : <>
            <Button variant="secondary" onClick={() => void run()} disabled={busy}>Try again</Button>
            <Button disabled={busy || !improved.trim()} onClick={() => {
              if (onInsert(improved)) onClose();
              else setError('The console is not ready for input. Copy the prompt, or retry when the session is ready.');
            }}>Insert into console</Button>
          </>}
      </div>
    </Modal>
  );
}
