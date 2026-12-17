/**
 * Lets another panel type text into a specific live console (for example the
 * plan studio's suggestion chips) without coupling to the terminal component.
 * The matching TerminalView replaces the console's current draft with the text
 * (it is not submitted) and marks the event handled.
 */
export const TERMINAL_INSERT_EVENT = 'cw:terminal-insert';

interface TerminalInsertDetail {
  sessionId: string;
  text: string;
}

/** True when a mounted console for `sessionId` accepted the text. */
export function requestTerminalInsert(sessionId: string, text: string, target: EventTarget = window): boolean {
  const event = new CustomEvent<TerminalInsertDetail>(TERMINAL_INSERT_EVENT, {
    detail: { sessionId, text }, cancelable: true,
  });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

/** Registers a console as the insert target for its session; returns the unsubscribe. */
export function onTerminalInsert(
  sessionId: string,
  insert: (text: string) => boolean,
  target: EventTarget = window,
): () => void {
  const listener = (event: Event) => {
    const { detail } = event as CustomEvent<TerminalInsertDetail>;
    if (detail?.sessionId === sessionId && insert(detail.text)) event.preventDefault();
  };
  target.addEventListener(TERMINAL_INSERT_EVENT, listener);
  return () => target.removeEventListener(TERMINAL_INSERT_EVENT, listener);
}
