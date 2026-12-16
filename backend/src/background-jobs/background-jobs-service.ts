import { ConflictError, NotFoundError } from '../kernel/error-types.js';

export type JobCategory = 'system' | 'usage' | 'tracker' | 'metasession' | 'automation' | 'analysis';
export type JobState = 'idle' | 'running' | 'queued' | 'error' | 'paused' | 'disabled' | 'unknown';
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
  runs: number;
  paused: boolean;
  actions: Array<'run' | 'pause' | 'resume'>;
}
type Definition = Pick<BackgroundJob, 'id' | 'label' | 'category' | 'description'> & {
  run?: () => unknown | Promise<unknown>;
  intervalMs?: number;
  pausable?: boolean;
  read?: () => Partial<Pick<BackgroundJob, 'state' | 'active' | 'queued' | 'description' | 'lastError'>>;
};
export interface BackgroundJobs {
  snapshot(): { measuredAt: number; jobs: BackgroundJob[] };
  action(id: string, action: 'run' | 'pause' | 'resume'): void;
}

/** Owns periodic work without overlap. Reads never start work or probe the OS. */
export function createBackgroundJobs(deps: {
  now(): number;
  schedule(callback: () => void, ms: number): () => void;
  maxJobs: number;
  onError(id: string, error: unknown): void;
}) {
  const jobs = new Map<string, { definition: Definition; view: BackgroundJob; cancel?: () => void; promise?: Promise<unknown> }>();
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
    job.view.nextRunAt = deps.now() + job.definition.intervalMs;
    job.cancel = deps.schedule(() => { void execute(job).catch(() => {}); }, job.definition.intervalMs);
  };
  async function track<T>(id: string, task: () => T | Promise<T>): Promise<T> {
    const job = find(id);
    if (closed) throw new ConflictError('Background jobs are stopped');
    job.view.active++;
    job.view.startedAt = deps.now();
    job.view.runs++;
    let result: T;
    try {
      result = await task();
      job.view.lastSuccessAt = deps.now();
      job.view.lastError = null;
    } catch (error) {
      // Raw provider output can include credentials. Diagnostics own the detailed report.
      job.view.lastError = 'Background job failed. Check Diagnostics for details, then retry.';
      deps.onError(id, error);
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
        nextRunAt: null, startedAt: null, finishedAt: null, lastSuccessAt: null, lastError: null,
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
    close() {
      closed = true;
      for (const job of jobs.values()) { job.cancel?.(); job.cancel = undefined; job.view.nextRunAt = null; }
    },
  };
}
