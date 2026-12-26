import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button } from '../../components/ui.js';
import { Spinner } from '../../components/loading.js';
import type { MetaSessionInfo, MetaSessionState } from '../../lib/types.js';
import { formatDuration, purposeLabel } from '../../lib/metasession-format.js';

/** Last console exchange the user ran on this session (kept while the modal is open). */
interface ConsoleExchange {
  prompt: string;
  reply: string | null;
  error: string | null;
}

/** Pixels from the bottom within which the screen keeps following new output. */
const FOLLOW_SLACK_PX = 24;

/** Console status when no turn is streaming on the session. */
const IDLE_STATUS: Record<MetaSessionState, string> = {
  idle: 'Idle · ready for a prompt',
  warming: 'Starting…',
  busy: 'Busy',
};

/**
 * Mini terminal for one metasession: the command running on it right now with
 * its streamed tool activity and reply, plus a prompt box that runs a turn on
 * this exact session when it is idle.
 */
export function MetasessionConsole({
  info,
  now,
  onPrompt,
}: {
  info: MetaSessionInfo;
  now: number;
  /** Runs one prompt on this session and resolves with the assistant's reply. */
  onPrompt: (prompt: string) => Promise<string>;
}) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [exchange, setExchange] = useState<ConsoleExchange | null>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const live = info.live;
  const ready = info.state === 'idle' && !info.retiring;
  const canSend = ready && !sending && draft.trim().length > 0;

  const streamed = `${live?.activity?.length ?? 0}:${live?.responseChars ?? live?.response.length ?? 0}:${exchange?.reply?.length ?? 0}`;
  useLayoutEffect(() => {
    const screen = screenRef.current;
    if (screen && followRef.current) screen.scrollTop = screen.scrollHeight;
  }, [streamed, live?.startedAt]);
  useEffect(() => { followRef.current = true; }, [live?.startedAt]);

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!canSend) return;
    const prompt = draft;
    setSending(true);
    setDraft('');
    followRef.current = true;
    setExchange({ prompt, reply: null, error: null });
    try {
      const reply = await onPrompt(prompt);
      setExchange({ prompt, reply, error: null });
    } catch (error) {
      setExchange({ prompt, reply: null, error: error instanceof Error ? error.message : String(error) });
    } finally {
      setSending(false);
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void send();
  };

  const status = live
    ? `Running · ${formatDuration(Math.max(0, now - live.startedAt))}`
    : info.retiring ? 'Retiring' : IDLE_STATUS[info.state];
  // The server sends a bounded prompt preview and reply tail with their full lengths.
  const promptChars = live?.promptChars ?? live?.prompt.length ?? 0;
  const responseChars = live?.responseChars ?? live?.response.length ?? 0;

  return (
    <section className="metasession-console" aria-label="Metasession console">
      <div className="metasession-console-head">
        <span className={`metasession-chip-dot metasession-dot-${live ? 'busy' : info.state}`} />
        <span className="metasession-console-title">Console</span>
        <span className="metasession-console-status" role="status">{status}</span>
      </div>
      <div
        ref={screenRef}
        className="metasession-console-screen"
        role="log"
        aria-live="off"
        aria-label="Console output"
        onScroll={(event) => {
          const el = event.currentTarget;
          followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_SLACK_PX;
        }}
      >
        {live ? (
          <>
            <div className="metasession-console-cmd">
              <span className="metasession-console-sigil">$</span>
              {live.label ?? purposeLabel(live.purpose)}
            </div>
            <details className="metasession-console-prompt">
              <summary>Prompt sent ({promptChars.toLocaleString()} chars)</summary>
              {promptChars > live.prompt.length && (
                <p className="metasession-console-empty">
                  Showing the first {live.prompt.length.toLocaleString()} characters.
                </p>
              )}
              <pre>{live.prompt}</pre>
            </details>
            {(live.activity ?? []).map((line, index) => (
              <div key={index} className="metasession-console-activity">› {line}</div>
            ))}
            {live.response.length === 0 ? (
              <p className="metasession-turn-waiting">
                <Spinner /> Waiting for the assistant to respond…
              </p>
            ) : (
              <>
                {responseChars > live.response.length && (
                  <p className="metasession-console-empty">
                    Showing the last {live.response.length.toLocaleString()} of {responseChars.toLocaleString()} characters.
                  </p>
                )}
                <pre className="metasession-console-reply">{live.response}</pre>
              </>
            )}
          </>
        ) : exchange ? (
          <>
            <div className="metasession-console-cmd">
              <span className="metasession-console-sigil">&gt;</span>
              {exchange.prompt}
            </div>
            {exchange.reply !== null && <pre className="metasession-console-reply">{exchange.reply}</pre>}
            {exchange.error !== null && <div className="metasession-console-error">{exchange.error}</div>}
            {exchange.reply === null && exchange.error === null && (
              <p className="metasession-turn-waiting"><Spinner /> Sending…</p>
            )}
          </>
        ) : (
          <p className="metasession-console-empty">
            No command running. Send a prompt below to use this session directly.
          </p>
        )}
      </div>
      <form className="metasession-console-input" onSubmit={(event) => void send(event)}>
        <textarea
          aria-label="Prompt for this metasession"
          value={draft}
          rows={2}
          disabled={!ready || sending}
          placeholder={ready ? 'Ask this metasession… (Ctrl+Enter to send)' : 'Available when the session is idle'}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <Button type="submit" loading={sending} disabled={!canSend}>Send</Button>
      </form>
    </section>
  );
}
