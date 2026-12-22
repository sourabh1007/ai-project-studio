/**
 * Off-thread watchdog for the backend's event loop.
 *
 * The in-loop stall detector (`stall-detector.ts`) can only report a stall
 * after it ends, so a loop that never unblocks left no evidence at all: the
 * log simply stopped, every request was refused once the listen queue filled,
 * and the window showed "Failed to fetch" forever. This logic runs in a
 * worker thread that watches a heartbeat the main thread writes to shared
 * memory. While the loop is blocked it reports how long, the main thread's
 * JavaScript stack and a trail of recent activity; past a hard limit it ends
 * the process so the desktop supervisor restarts a working backend.
 */

/** One record the watchdog writes to the log while the main thread cannot. */
export interface WatchdogRecord {
  level: 'warn' | 'error' | 'info';
  message: string;
  data: Record<string, unknown>;
}

export interface LoopWatchdogDeps {
  now(): number;
  /** Epoch ms of the main thread's latest heartbeat. */
  lastBeat(): number;
  /** Blocked this long, report it with a stack and the activity trail. */
  reportAfterMs: number;
  /** Blocked this long, end the process; 0 never ends it. */
  terminateAfterMs: number;
  /**
   * The main thread's JavaScript stack, or null when it did not answer in time
   * (it is inside native code: synchronous I/O or a native addon).
   */
  captureStack(): Promise<string[] | null>;
  /** Recent main-thread activity, oldest first. */
  trail(): string[];
  report(record: WatchdogRecord): void;
  terminate(): void;
}

export interface LoopWatchdog {
  /** Call periodically from the watchdog thread. */
  check(): Promise<void>;
}

export function createLoopWatchdog(deps: LoopWatchdogDeps): LoopWatchdog {
  let reported = false;
  let terminating = false;
  let longestMs = 0;
  let checking = false;
  return {
    async check() {
      if (checking || terminating) return;
      checking = true;
      try {
        const blockedMs = Math.max(0, deps.now() - deps.lastBeat());
        if (blockedMs < deps.reportAfterMs) {
          if (reported) {
            deps.report({ level: 'info', message: 'Event loop recovered', data: { blockedMs: longestMs } });
            reported = false;
            longestMs = 0;
          }
          return;
        }
        longestMs = Math.max(longestMs, blockedMs);
        if (!reported) {
          reported = true;
          const stack = await deps.captureStack();
          deps.report({
            level: 'error',
            message: 'Event loop blocked',
            data: {
              blockedMs,
              ...(stack ? { stack } : { stack: null, note: 'The main thread is inside native code (synchronous I/O or a native addon) and did not yield a JavaScript stack.' }),
              trail: deps.trail(),
            },
          });
        }
        const blockedNow = Math.max(0, deps.now() - deps.lastBeat());
        if (deps.terminateAfterMs > 0 && blockedNow >= deps.terminateAfterMs) {
          terminating = true;
          deps.report({
            level: 'error',
            message: 'Terminating unresponsive backend',
            data: { blockedMs: blockedNow, terminateAfterMs: deps.terminateAfterMs, trail: deps.trail() },
          });
          deps.terminate();
        }
      } finally {
        checking = false;
      }
    },
  };
}

/** Fixed-size slots of a shared activity trail: [u16 length][utf-8 bytes]. */
const SLOT_BYTES = 256;
const HEADER_INTS = 1;
/** Exported for tests: where the write counter folds back. */
export const TRAIL_COUNTER_LIMIT = 2 ** 30;

/** Allocates the shared memory for a trail holding the last `slots` entries. */
export function createTrailBuffer(slots: number): SharedArrayBuffer {
  return new SharedArrayBuffer(HEADER_INTS * 4 + slots * SLOT_BYTES);
}

function slotCount(buffer: SharedArrayBuffer): number {
  return Math.floor((buffer.byteLength - HEADER_INTS * 4) / SLOT_BYTES);
}

/** Appends one entry (truncated to fit a slot) from the main thread. */
export function writeTrail(buffer: SharedArrayBuffer, text: string): void {
  const slots = slotCount(buffer);
  const counter = new Int32Array(buffer, 0, HEADER_INTS);
  const index = Atomics.load(counter, 0);
  const bytes = new TextEncoder().encode(text);
  const length = Math.min(bytes.length, SLOT_BYTES - 2);
  const slot = new Uint8Array(buffer, HEADER_INTS * 4 + (index % slots) * SLOT_BYTES, SLOT_BYTES);
  slot[0] = length & 0xff;
  slot[1] = length >> 8;
  slot.set(bytes.subarray(0, length), 2);
  // Keep counting past the slot count so the reader knows the ring is full;
  // fold back before overflow without changing the slot the next write uses.
  const next = index + 1;
  Atomics.store(counter, 0, next >= TRAIL_COUNTER_LIMIT ? slots + (next % slots) : next);
}

/** Reads the retained entries, oldest first. */
export function readTrail(buffer: SharedArrayBuffer): string[] {
  const slots = slotCount(buffer);
  const written = Atomics.load(new Int32Array(buffer, 0, HEADER_INTS), 0);
  const decoder = new TextDecoder();
  const entries: string[] = [];
  for (let offset = slots; offset >= 1; offset -= 1) {
    const index = written - offset;
    if (index < 0) continue;
    const slot = new Uint8Array(buffer, HEADER_INTS * 4 + (index % slots) * SLOT_BYTES, SLOT_BYTES);
    const length = slot[0] | (slot[1] << 8);
    entries.push(decoder.decode(slot.subarray(2, 2 + length)));
  }
  return entries;
}
