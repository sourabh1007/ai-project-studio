/**
 * Reconnect policy for the console's WebSocket. A console reattaches to the same
 * CLI process; typed input is never replayed, so retrying is always safe.
 */

/** Longest wait between reconnect attempts. */
export const RECONNECT_MAX_MS = 30_000;
/** Client close code for a socket that stopped answering heartbeats. */
export const HEARTBEAT_TIMEOUT_CLOSE = 4001;
/** Client close code for a backend that never acknowledged the attach. */
export const HANDSHAKE_TIMEOUT_CLOSE = 4408;

/** 1s, 2s, 4s … capped at {@link RECONNECT_MAX_MS}. */
export function reconnectDelay(attempt: number): number {
  return Math.min(RECONNECT_MAX_MS, 1000 * 2 ** Math.max(0, Math.floor(attempt)));
}

/**
 * Whether a closed socket should be retried. Server rejections (4400+: bad
 * protocol, forbidden origin, unknown session) are final; transport drops,
 * stalled heartbeats and slow handshakes are retried.
 */
export function shouldReconnect(code: number): boolean {
  return code < 4400 || code === HANDSHAKE_TIMEOUT_CLOSE;
}
