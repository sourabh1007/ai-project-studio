export interface BackgroundJob {
  id: string;
  label: string;
  category: 'system' | 'usage' | 'tracker' | 'metasession' | 'automation' | 'analysis';
  description: string;
  state: 'idle' | 'running' | 'queued' | 'error' | 'paused' | 'disabled' | 'unknown';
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
export interface BackgroundJobsSnapshot {
  measuredAt: number;
  jobs: BackgroundJob[];
}
