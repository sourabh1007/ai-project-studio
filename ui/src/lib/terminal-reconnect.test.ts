import { describe, expect, it } from 'vitest';
import {
  HANDSHAKE_TIMEOUT_CLOSE, HEARTBEAT_TIMEOUT_CLOSE, RECONNECT_MAX_MS, reconnectDelay, shouldReconnect,
} from './terminal-reconnect.js';

describe('terminal reconnect policy', () => {
  it('backs off exponentially and caps the wait', () => {
    expect([0, 1, 2, 3, 4].map(reconnectDelay)).toEqual([1000, 2000, 4000, 8000, 16_000]);
    expect(reconnectDelay(5)).toBe(RECONNECT_MAX_MS);
    expect(reconnectDelay(50)).toBe(RECONNECT_MAX_MS);
    expect(reconnectDelay(-3)).toBe(1000);
  });

  it('retries transport drops, stalls and slow handshakes but not server rejections', () => {
    expect(shouldReconnect(1006)).toBe(true);
    expect(shouldReconnect(HEARTBEAT_TIMEOUT_CLOSE)).toBe(true);
    expect(shouldReconnect(HANDSHAKE_TIMEOUT_CLOSE)).toBe(true);
    expect(shouldReconnect(4400)).toBe(false);
    expect(shouldReconnect(4404)).toBe(false);
  });
});
