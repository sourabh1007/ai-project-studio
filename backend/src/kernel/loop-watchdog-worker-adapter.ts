import { Worker, parentPort, workerData } from 'node:worker_threads';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { dailyLogFileName } from '../logging/config.js';
import { createLoopWatchdog, createTrailBuffer, readTrail, writeTrail, type WatchdogRecord } from './loop-watchdog.js';

/**
 * Starts the off-thread event-loop watchdog (see loop-watchdog.ts). Thin IO:
 * the heartbeat timer, the worker, the inspector stack capture, the direct log
 * append and the process kill. Logic lives in the covered pure module.
 */
export interface LoopWatchdogHandle {
  /** Adds one entry to the activity trail reported with a blocked loop. */
  trail(text: string): void;
  stop(): Promise<void>;
}

interface WatchdogWorkerData {
  kind: 'loop-watchdog';
  beat: SharedArrayBuffer;
  trail: SharedArrayBuffer;
  /** Resolves today's log file; evaluated in the worker so midnight rolls over. */
  logFile: { directory: string; filePrefix: string } | null;
  reportAfterMs: number;
  terminateAfterMs: number;
}

const BEAT_MS = 1_000;
const STACK_TIMEOUT_MS = 3_000;
const TRAIL_SLOTS = 48;

export function startLoopWatchdog(options: {
  reportAfterMs: number;
  terminateAfterMs: number;
  logFile: { directory: string; filePrefix: string } | null;
  onError: (error: unknown) => void;
}): LoopWatchdogHandle {
  const beatBuffer = new SharedArrayBuffer(8);
  const beat = new BigInt64Array(beatBuffer);
  const trailBuffer = createTrailBuffer(TRAIL_SLOTS);
  const pulse = () => Atomics.store(beat, 0, BigInt(Date.now()));
  pulse();
  const timer = setInterval(pulse, BEAT_MS);
  timer.unref();
  const data: WatchdogWorkerData = {
    kind: 'loop-watchdog', beat: beatBuffer, trail: trailBuffer, logFile: options.logFile,
    reportAfterMs: options.reportAfterMs, terminateAfterMs: options.terminateAfterMs,
  };
  const worker = new Worker(new URL(import.meta.url), { workerData: data, resourceLimits: { maxOldGenerationSizeMb: 32 } });
  worker.unref();
  worker.on('error', options.onError);
  return {
    trail: (text) => writeTrail(trailBuffer, `${new Date().toISOString().slice(11, 23)} ${text}`),
    stop: async () => { clearInterval(timer); await worker.terminate(); },
  };
}

function todayLogPath(logFile: NonNullable<WatchdogWorkerData['logFile']>): string {
  return join(logFile.directory, dailyLogFileName(logFile.filePrefix, new Date()));
}

async function runWorker(data: WatchdogWorkerData): Promise<void> {
  const { Session } = await import('node:inspector');
  const beat = new BigInt64Array(data.beat);
  const write = (record: WatchdogRecord) => {
    const line = JSON.stringify({ ts: new Date().toISOString(), level: record.level, message: record.message, data: { source: 'loop-watchdog', ...record.data } });
    try {
      if (data.logFile) appendFileSync(todayLogPath(data.logFile), `${line}\n`);
    } catch { /* The stderr copy below still reaches the desktop supervisor. */ }
    try { process.stderr.write(`${line}\n`); } catch { /* Nothing else can report it. */ }
  };
  let session: InstanceType<typeof Session> | null = null;
  // A pause requested while the main thread is inside native code is delivered
  // when it returns to JavaScript, possibly after the capture timed out. Every
  // pause is resumed immediately so the watchdog never leaves the backend halted.
  let pending: ((frames: string[]) => void) | null = null;
  const ensureSession = () => {
    if (session) return session;
    const created = new Session();
    created.connectToMainThread();
    // Call frames carry only a script id; its URL arrives in scriptParsed events.
    const scriptUrls = new Map<string, string>();
    created.on('Debugger.scriptParsed', ({ params }) => { if (params.url) scriptUrls.set(params.scriptId, params.url); });
    created.on('Debugger.paused', ({ params }) => {
      const frames = params.callFrames.slice(0, 25).map((frame) =>
        `${frame.functionName || '<anonymous>'} (${scriptUrls.get(frame.location.scriptId) || frame.url}:${frame.location.lineNumber + 1}:${(frame.location.columnNumber ?? 0) + 1})`);
      created.post('Debugger.resume', () => created.post('Debugger.disable'));
      if (pending) { pending(frames); pending = null; }
      else write({ level: 'warn', message: 'Event loop resumed from native code', data: { stack: frames } });
    });
    session = created;
    return created;
  };
  const monitor = createLoopWatchdog({
    now: () => Date.now(),
    lastBeat: () => Number(Atomics.load(beat, 0)),
    reportAfterMs: data.reportAfterMs,
    terminateAfterMs: data.terminateAfterMs,
    captureStack: () => new Promise((resolve) => {
      const timeout = setTimeout(() => { pending = null; resolve(null); }, STACK_TIMEOUT_MS);
      pending = (frames) => { clearTimeout(timeout); resolve(frames); };
      try {
        const active = ensureSession();
        active.post('Debugger.enable', () => active.post('Debugger.pause'));
      } catch {
        clearTimeout(timeout);
        pending = null;
        resolve(null);
      }
    }),
    trail: () => readTrail(data.trail),
    report: write,
    terminate: () => process.kill(process.pid, 'SIGKILL'),
  });
  setInterval(() => void monitor.check(), BEAT_MS);
}

if (parentPort && (workerData as WatchdogWorkerData | undefined)?.kind === 'loop-watchdog') {
  void runWorker(workerData as WatchdogWorkerData);
}
