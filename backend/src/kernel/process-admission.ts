import {
  DEFAULT_IDE_QUEUE_RESERVE, DEFAULT_MEMORY_WAIT_MS, DEFAULT_MIN_FREE_MEMORY_MB, processAdmissionConfigSchema, type ProcessAdmissionConfig,
} from './process-admission-config.js';
import { AppError } from './error-types.js';

type AdmissionRefusal = 'queue-full' | 'cancelled' | 'closed' | 'low-memory';
export interface MemoryReading { freeMemoryMb: number; minFreeMemoryMb: number }

/**
 * Admission refused a process. This is a capacity or lifecycle condition, not a
 * defect, so it must not surface as a bare "Internal server error" — that told
 * the user nothing and looked identical to a crash. `conflict` maps to a status
 * the client can act on, and the message names the actual limit reached.
 */
export class ProcessAdmissionError extends AppError {
  readonly reason: AdmissionRefusal;

  constructor(reason: AdmissionRefusal, memory?: MemoryReading) {
    super('conflict', reason === 'low-memory' && memory
      ? `Not enough free memory to start another AI process (${memory.freeMemoryMb} MB free; `
        + `${memory.minFreeMemoryMb} MB is kept in reserve). Idle metasessions are being released; `
        + 'close other apps or sessions, then retry.'
      : ADMISSION_MESSAGES[reason]);
    this.name = 'ProcessAdmissionError';
    this.reason = reason;
  }
}

const ADMISSION_MESSAGES: Record<AdmissionRefusal, string> = {
  'queue-full':
    'The AI process limit is fully subscribed and the wait queue is full. Reduce the warm pool size or raise the process limit in Settings, then retry.',
  cancelled: 'The AI process request was cancelled before it started.',
  closed: 'The backend is shutting down and is not starting new AI processes.',
  'low-memory': 'Not enough free memory to start another AI process. Close other apps or sessions, then retry.',
};

export interface ProcessPermit {
  /** Native exit, or confirmed failure before native spawn, is required. */
  release(): void;
  /** Warm owners retire idle clients immediately and busy clients on safe release. */
  onRetire(handler: () => void): void;
}
export interface QueuePermit { release(): void }
export interface ProcessAdmission {
  canAcquireWarm(): boolean;
  limits(): ProcessAdmissionConfig;
  acquireCold(signal?: AbortSignal): Promise<ProcessPermit>;
  tryAcquireWarm(): ProcessPermit | null;
  /**
   * Reserves a wait-queue slot. Agent-lane waiters may not take the last
   * `ideQueueReserve` slots, so an agent burst never starves IDE work.
   */
  reserveQueue(onClose: () => void, lane?: 'ide' | 'agent'): QueuePermit;
  onCapacityChange(handler: () => void): () => void;
  reconfigure(config: ProcessAdmissionConfig): void;
  close(): void;
  stats(): { processes: number; warmProcesses: number; queued: number; closed: boolean };
  /** Measured free memory against the shared reserve; null when memory is not measured. */
  memory(): (MemoryReading & { low: boolean }) | null;
  /**
   * Periodic memory re-check: admits memory-blocked launches once memory
   * recovers (and wakes warm pools), or fails them after `memoryWaitMs`.
   */
  recheckMemory(): void;
}

interface ProcessAdmissionDeps {
  /** Measured free system memory in MB; null when it cannot be read (admits). */
  freeMemoryMb?: () => number | null;
  now?: () => number;
}

interface Reservation { warm: boolean; retiring: boolean; onRetire?: () => void }
interface Waiter {
  resolve(permit: ProcessPermit): void;
  reject(error: Error): void;
  queue: QueuePermit;
  signal?: AbortSignal;
  abort: () => void;
}

export function createProcessAdmission(initial: ProcessAdmissionConfig, deps: ProcessAdmissionDeps = {}): ProcessAdmission {
  let config = processAdmissionConfigSchema.parse(initial);
  let closed = false;
  const reservations = new Set<Reservation>();
  const queue = new Set<() => void>();
  const agentQueue = new Set<() => void>();
  const cold: Waiter[] = [];
  const listeners = new Set<() => void>();
  const now = deps.now ?? Date.now;
  // Set while a free slot exists but memory blocks a cold launch.
  let memoryBlockedSince: number | null = null;
  // A warm or cold start was refused for memory; recovery must wake the pools.
  let memoryDenied = false;
  const memory = (): (MemoryReading & { low: boolean }) | null => {
    const free = deps.freeMemoryMb?.();
    if (free === undefined || free === null || !Number.isFinite(free)) return null;
    const minFreeMemoryMb = config.minFreeMemoryMb ?? DEFAULT_MIN_FREE_MEMORY_MB;
    const freeMemoryMb = Math.floor(free);
    return { freeMemoryMb, minFreeMemoryMb, low: freeMemoryMb < minFreeMemoryMb };
  };
  const memoryAllows = () => {
    if (memory()?.low !== true) return true;
    memoryDenied = true;
    return false;
  };
  const warmCount = () => [...reservations].filter((entry) => entry.warm).length;
  const canAcquireWarm = () =>
    !closed && cold.length === 0 && reservations.size < config.maxProcesses && warmCount() < config.maxWarmProcesses
    && memoryAllows();
  const notify = () => { for (const listener of [...listeners]) listener(); };
  const remove = (waiter: Waiter) => {
    const index = cold.indexOf(waiter);
    if (index !== -1) cold.splice(index, 1);
    waiter.signal?.removeEventListener('abort', waiter.abort);
    waiter.queue.release();
  };
  const pump = () => {
    while (!closed && cold.length > 0 && reservations.size < config.maxProcesses) {
      if (!memoryAllows()) {
        memoryBlockedSince ??= now();
        return;
      }
      memoryBlockedSince = null;
      const waiter = cold[0];
      remove(waiter);
      waiter.resolve(reserve(false));
    }
  };
  const reserve = (warm: boolean): ProcessPermit => {
    const entry: Reservation = { warm, retiring: false };
    reservations.add(entry);
    return {
      release() {
        if (!reservations.delete(entry)) return;
        pump();
        notify();
      },
      onRetire(handler) {
        entry.onRetire = handler;
        if (reservations.has(entry) && entry.retiring) handler();
      },
    };
  };
  const reserveQueue = (onClose: () => void, lane?: 'ide' | 'agent'): QueuePermit => {
    if (closed) throw new ProcessAdmissionError('closed');
    if (queue.size >= config.maxQueued) throw new ProcessAdmissionError('queue-full');
    // Agent work always keeps at least one slot of its own.
    const ideReserve = Math.min(config.ideQueueReserve ?? DEFAULT_IDE_QUEUE_RESERVE, config.maxQueued - 1);
    if (lane === 'agent' && agentQueue.size >= config.maxQueued - ideReserve) throw new ProcessAdmissionError('queue-full');
    // Each reservation has independent identity, even if callers reuse a callback.
    const cancel = () => { queue.delete(cancel); agentQueue.delete(cancel); onClose(); };
    queue.add(cancel);
    if (lane === 'agent') agentQueue.add(cancel);
    return { release: () => { queue.delete(cancel); agentQueue.delete(cancel); } };
  };

  return {
    canAcquireWarm,
    limits: () => ({ ...config }),
    reserveQueue,
    acquireCold(signal) {
      if (closed) return Promise.reject(new ProcessAdmissionError('closed'));
      if (signal?.aborted) return Promise.reject(new ProcessAdmissionError('cancelled'));
      if (cold.length === 0 && reservations.size < config.maxProcesses && memoryAllows()) return Promise.resolve(reserve(false));
      return new Promise((resolve, reject) => {
        let waiter: Waiter;
        const cancel = (kind: 'closed' | 'cancelled') => {
          remove(waiter);
          reject(new ProcessAdmissionError(kind));
        };
        const ticket = reserveQueue(() => cancel('closed'));
        waiter = { resolve, reject, queue: ticket, signal, abort: () => cancel('cancelled') };
        cold.push(waiter);
        signal?.addEventListener('abort', waiter.abort, { once: true });
        if (reservations.size < config.maxProcesses) memoryBlockedSince ??= now();
      });
    },
    tryAcquireWarm() {
      if (!canAcquireWarm()) return null;
      return reserve(true);
    },
    onCapacityChange(handler) {
      listeners.add(handler);
      return () => { listeners.delete(handler); };
    },
    reconfigure(next) {
      config = processAdmissionConfigSchema.parse(next);
      const warms = [...reservations].filter((entry) => entry.warm);
      const coldCount = reservations.size - warms.length;
      const keep = Math.max(0, Math.min(config.maxWarmProcesses, config.maxProcesses - coldCount));
      for (const entry of warms.slice(keep)) {
        if (entry.retiring) continue;
        entry.retiring = true;
        entry.onRetire?.();
      }
      pump();
      notify();
    },
    close() {
      closed = true;
      for (const cancel of [...queue]) cancel();
      listeners.clear();
    },
    stats: () => ({ processes: reservations.size, warmProcesses: warmCount(), queued: queue.size, closed }),
    memory,
    recheckMemory() {
      if (closed) return;
      const reading = memory();
      if (reading?.low !== true) {
        memoryBlockedSince = null;
        pump();
        if (memoryDenied) {
          memoryDenied = false;
          notify();
        }
        return;
      }
      if (memoryBlockedSince === null || now() - memoryBlockedSince < (config.memoryWaitMs ?? DEFAULT_MEMORY_WAIT_MS)) return;
      memoryBlockedSince = null;
      for (const waiter of [...cold]) {
        remove(waiter);
        waiter.reject(new ProcessAdmissionError('low-memory', reading));
      }
      // Warm pools may take the slots the failed launches were waiting for.
      notify();
    },
  };
}
