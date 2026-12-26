import { ConflictError, NotFoundError } from '../kernel/error-types.js';

type JobCategory = 'system' | 'usage' | 'tracker' | 'metasession' | 'automation' | 'analysis';
type JobState = 'idle' | 'running' | 'queued' | 'error' | 'paused' | 'disabled' | 'unknown';
export interface BackgroundJob {
  id: string;
  label: string;
  category: JobCategory;
  description: string;
  state: JobState;
  active: number;
  queued: number;
  intervalMs: number | null;
  nextRunAt: number | null;
  startedAt: number | null;
  finishedAt: number | null;
  lastSuccessAt: number | null;
  lastError: string | null;
  /** Consecutive failures with the same error; 0 after a success or a reset. */
  failures: number;
  /** When a backed-off job may run again, or null when it is not backing off. */
  retryAt: number | null;
  runs: number;
  paused: boolean;
  actions: Array<'run' | 'pause' | 'resume'>;
}
type Definition = Pick<BackgroundJob, 'id' | 'label' | 'category' | 'description'> & {
  run?: () => unknown | Promise<unknown>;
  intervalMs?: number;
  pausable?: boolean;
  /**
   * Opts a subsystem-driven (tracked) job into failure backoff: while backing
   * off, 	rack skips the work with {@link BackgroundJobBackoffError}. Interval
   * jobs back off automatically from their intervalMs.
   */
  backoffMs?: number;
  read?: () => Partial<Pick<BackgroundJob, 'state' | 'active' | 'queued' | 'description' | 'lastError'>>;
};
export interface BackgroundJobs {
  snapshot(): { measuredAt: number; jobs: BackgroundJob[] };
  action(id: string, action: 'run' | 'pause' | 'resume'): void;
}

/** Thrown by 	rack instead of running a job that is backing off after repeated failures. */
export class BackgroundJobBackoffError extends Error {
  constructor(readonly retryAt: number) {
    super(`Still failing after repeated attempts; the next retry is at ${new Date(retryAt).toISOString()}.`);
    this.name = 'BackgroundJobBackoffError';
  }
}

function signatureOf(error: unknown): string {
  return error instanceof Error ? `:${error.message}` : String(error);
}

/**
 * Owns periodic work without overlap. Reads never start work or probe the OS.
 * Consecutive identical failures back off exponentially (capped), are logged
 * once and then summarized, and reset on success or {@link resetBackoff}.
 */
export function createBackgroundJobs(deps: {
  now(): number;
  schedule(callback: () => void, ms: number): () => void;
  maxJobs: number;
  /** Longest delay between retries of a repeatedly failing job. */
  maxBackoffMs: number;
  /** First failure of a streak (or a different error): the full error for Diagnostics. */
  onError(id: string, error: unknown): void;
  /** A repeat of the same failure: a summary instead of the full error every run. */
  onStillFailing(id: string, status: { failures: number; retryAt: number | null }): void;
}) {
  const jobs = new Map<string, {
    definition: Definition; view: BackgroundJob; cancel?: () => void; promise?: Promise<unknown>; signature?: string;
  }>();
  let closed = false;
  const find = (id: string) => {
    const job = jobs.get(id);
    if (!job) throw new NotFoundError('Background job not found');
    return job;
  };
  const schedule = (job: ReturnType<typeof find>) => {
    job.cancel?.();
    job.cancel = undefined;
    job.view.nextRunAt = null;
    if (closed || job.view.paused || !job.definition.intervalMs) return;
    const delay = job.view.retryAt === null ? job.definition.intervalMs : Math.max(0, job.view.retryAt - deps.now());
    job.view.nextRunAt = deps.now() + delay;
    job.cancel = deps.schedule(() => { void execute(job).catch(() => {}); }, delay);
  };
  const failed = (job: ReturnType<typeof find>, error: unknown) => {
    const signature = signatureOf(error);
    job.view.failures = job.view.failures > 0 && job.signature === signature ? job.view.failures + 1 : 1;
    job.signature = signature;
    const base = job.definition.intervalMs ?? job.definition.backoffMs;
    // Measured from the attempt's start so a caller's fixed cadence (e.g. a
    // 10-minute warmer) lands exactly on the retry time instead of one tick late.
    job.view.retryAt = base
      ? job.view.startedAt! + Math.min(deps.maxBackoffMs, base * 2 ** Math.min(job.view.failures - 1, 30)) : null;
    // Raw provider output can include credentials. Diagnostics own the detailed report.
    job.view.lastError = job.view.failures === 1
      ? 'Background job failed. Check Diagnostics for details, then retry.'
      : `Failed ${job.view.failures} times in a row with the same error; retries are slowed down until it succeeds. `
        + 'Check Diagnostics for details, fix the cause, then retry.';
    if (job.view.failures === 1) deps.onError(job.view.id, error);
    else deps.onStillFailing(job.view.id, { failures: job.view.failures, retryAt: job.view.retryAt });
  };
  async function track<T>(id: string, task: () => T | Promise<T>): Promise<T> {
    const job = find(id);
    if (closed) throw new ConflictError('Background jobs are stopped');
    if (job.definition.backoffMs && job.view.retryAt !== null && deps.now() < job.view.retryAt) {
      throw new BackgroundJobBackoffError(job.view.retryAt);
    }
    job.view.active++;
    job.view.startedAt = deps.now();
    job.view.runs++;
    let result: T;
    try {
      result = await task();
      job.view.lastSuccessAt = deps.now();
      job.view.lastError = null;
      job.view.failures = 0;
      job.view.retryAt = null;
      job.signature = undefined;
    } catch (error) {
      failed(job, error);
      throw error;
    } finally {
      job.view.active--;
      job.view.finishedAt = deps.now();
    }
    return result;
  }
  function execute(job: ReturnType<typeof find>): Promise<unknown> {
    if (job.promise) return job.promise;
    job.cancel?.();
    job.cancel = undefined;
    job.view.nextRunAt = null;
    job.promise = track(job.view.id, job.definition.run!).finally(() => {
      job.promise = undefined;
      schedule(job);
    });
    return job.promise;
  }
  return {
    register(definition: Definition) {
      if (closed || jobs.has(definition.id) || jobs.size >= deps.maxJobs) throw new ConflictError('Background job registration is unavailable');
      const view: BackgroundJob = {
        id: definition.id, label: definition.label, category: definition.category, description: definition.description,
        state: 'idle', active: 0, queued: 0, intervalMs: definition.intervalMs ?? null,
        nextRunAt: null, startedAt: null, finishedAt: null, lastSuccessAt: null, lastError: null, failures: 0, retryAt: null,
        runs: 0, paused: false, actions: [],
      };
      const job = { definition: { ...definition }, view };
      jobs.set(definition.id, job);
      if (definition.run) void execute(job).catch(() => {});
    },
    track,
    snapshot() {
      return { measuredAt: deps.now(), jobs: [...jobs.values()].map(({ definition, view }) => {
        let observed: ReturnType<NonNullable<Definition['read']>> = {};
        try { observed = definition.read?.() ?? {}; }
        catch { observed = { state: 'unknown', lastError: 'The subsystem could not report its status.' }; }
        const job = { ...view, ...observed };
        if (job.nextRunAt === null && job.retryAt !== null && !job.paused && !closed) job.nextRunAt = job.retryAt;
        job.state = observed.state ?? (job.active > 0 ? 'running' : job.queued > 0 ? 'queued'
          : job.paused || closed ? 'paused' : job.lastError ? 'error' : 'idle');
        job.actions = closed || !definition.run ? [] : ['run'];
        if (!closed && definition.pausable && definition.run) job.actions.push(job.paused ? 'resume' : 'pause');
        return job;
      }) };
    },
    action(id: string, action: 'run' | 'pause' | 'resume') {
      const job = find(id);
      if (closed || !job.definition.run || (action !== 'run' && !job.definition.pausable)) {
        throw new ConflictError('This background job does not support that action');
      }
      if (action === 'run') { void execute(job).catch(() => {}); return; }
      job.view.paused = action === 'pause';
      if (job.view.paused) { job.cancel?.(); job.cancel = undefined; job.view.nextRunAt = null; }
      else if (!job.promise) schedule(job);
    },
    /** Forgets failure streaks (e.g. after a configuration or provider change) so work retries promptly. */
    resetBackoff(id?: string) {
      for (const job of id === undefined ? jobs.values() : [find(id)]) {
        if (job.view.failures === 0 && job.view.retryAt === null) continue;
        job.view.failures = 0;
        job.view.retryAt = null;
        job.signature = undefined;
        if (!job.promise && job.cancel) schedule(job);
      }
    },
    close() {
      closed = true;
      for (const job of jobs.values()) { job.cancel?.(); job.cancel = undefined; job.view.nextRunAt = null; }
    },
  };
}
