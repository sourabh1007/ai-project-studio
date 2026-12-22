import { useEffect, useRef, useState } from 'react';
import { useApi } from '../../app/api-context.js';
import { Button, ErrorText } from '../../components/ui.js';
import { LoadingGlyph } from '../../components/loading.js';
import { formatDateTime } from '../../lib/format.js';
import type { BackgroundJob, BackgroundJobsSnapshot } from './background-job-types.js';

const categories: Record<BackgroundJob['category'], string> = {
  system: 'System jobs', usage: 'Usage collection', tracker: 'Task Tracker jobs',
  metasession: 'Metasessions', automation: 'Automations', analysis: 'Analysis workers',
};
const time = (at: number | null) => at === null ? 'Not yet' : formatDateTime(new Date(at).toISOString());

export function BackgroundJobsSection() {
  const api = useApi();
  const [snapshot, setSnapshot] = useState<BackgroundJobsSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const mounted = useRef(false);
  const actionLock = useRef(false);
  const requestVersion = useRef(0);
  useEffect(() => {
    mounted.current = true;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let fetching = false;
    const refresh = async () => {
      if (fetching || actionLock.current || document.visibilityState === 'hidden') return;
      fetching = true;
      const version = ++requestVersion.current;
      try {
        const next = await api.getBackgroundJobs(abort.signal);
        if (!abort.signal.aborted && version === requestVersion.current) { setSnapshot(next); setError(null); }
      } catch {
        if (!abort.signal.aborted && version === requestVersion.current) setError('Background job status is unavailable. Showing the last received status; reconnecting automatically.');
      } finally { fetching = false; }
    };
    const poll = async () => {
      await refresh();
      if (!abort.signal.aborted) timer = setTimeout(() => void poll(), 2000);
    };
    void poll();
    const visible = () => { if (document.visibilityState !== 'hidden') void refresh(); };
    document.addEventListener('visibilitychange', visible);
    return () => { mounted.current = false; abort.abort(); clearTimeout(timer); document.removeEventListener('visibilitychange', visible); };
  }, [api]);

  async function act(job: BackgroundJob, action: BackgroundJob['actions'][number]) {
    if (actionLock.current) return;
    actionLock.current = true;
    requestVersion.current++;
    setPending(job.id);
    try {
      const next = await api.backgroundJobAction(job.id, action);
      if (mounted.current) { setSnapshot(next); setError(null); }
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : 'Background job action failed.');
    } finally { actionLock.current = false; if (mounted.current) setPending(null); }
  }
  const jobs = snapshot?.jobs.filter((job) => (!category || job.category === category)
    && (!errorsOnly || job.state === 'error' || job.lastError)
    && `${job.label} ${job.description} ${job.id}`.toLowerCase().includes(query.toLowerCase())) ?? [];
  return <section className="background-jobs" aria-label="Background jobs">
    <header className="background-jobs-header">
      <h2>Background jobs</h2>
      <span className="muted">{snapshot ? `${snapshot.jobs.length} jobs · Updated ${time(snapshot.measuredAt)}` : <LoadingGlyph size={14} />}</span>
    </header>
    <p className="muted">Live subsystem status, refreshed every two seconds. Green means running or healthy idle; red means a reported error.
      Unknown or disconnected status is not a resource diagnosis. Pausing a supported job stops future passes, never an in-flight session.</p>
    <p className="muted">Automatic optimization protects sessions and login processes. Only unused caches and spare background CLI workers are reclaimed.
      Studio diagnostic logs are kept for one UTC day; conversations, usage records and provider files are not deleted.</p>
    <div className="background-jobs-filters">
      <input className="input" type="search" aria-label="Search background jobs" placeholder="Search jobs…" value={query} onChange={(event) => setQuery(event.target.value)} />
      <select className="select" aria-label="Job category" value={category} onChange={(event) => setCategory(event.target.value)}>
        <option value="">All categories</option>
        {Object.entries(categories).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
      <label><input type="checkbox" checked={errorsOnly} onChange={(event) => setErrorsOnly(event.target.checked)} /> Errors only</label>
    </div>
    <ErrorText error={error} />
    {snapshot && jobs.length === 0 && <p>No matching background jobs.</p>}
    {Object.entries(categories).map(([id, label]) => {
      const entries = jobs.filter((job) => job.category === id);
      return entries.length > 0 && <section key={id} aria-label={label}>
        <h3>{label} <span className="muted">({entries.length})</span></h3>
        {entries.map((job) => <article key={job.id} className="background-job">
          <div className="background-jobs-header">
            <strong>{job.label}</strong>
            <span className={`background-job-state background-job-state--${error ? 'unknown' : job.state}`}>
              <span className="background-job-dot" aria-hidden="true" /> {error ? 'Status unavailable' : job.state}{job.paused && job.state === 'running' ? ' · pausing after this pass' : ''}
            </span>
          </div>
          <p className="muted">{job.description}</p>
          <dl className="background-job-times">
            <div><dt>Active / queued</dt><dd>{job.active} / {job.queued}</dd></div>
            <div><dt>Last started</dt><dd>{time(job.startedAt)}</dd></div>
            <div><dt>Last successful</dt><dd>{time(job.lastSuccessAt)}</dd></div>
            <div><dt>Next pass</dt><dd>{job.nextRunAt === null ? job.intervalMs === null ? 'On demand / subsystem managed' : 'Not scheduled' : time(job.nextRunAt)}</dd></div>
          </dl>
          {job.lastError && <p className="background-job-error">{job.lastError}</p>}
          <div className="background-job-actions">
            {job.actions.map((action) => <Button key={action} variant="secondary" disabled={pending !== null || action === 'run' && job.active > 0}
              onClick={() => void act(job, action)} ariaLabel={`${action === 'run' ? 'Run now' : action === 'pause' ? 'Pause' : 'Resume'} ${job.label}`}>
              {pending === job.id ? <LoadingGlyph size={12} /> : null}{action === 'run' ? 'Run now / retry' : action === 'pause' ? 'Pause' : 'Resume'}
            </Button>)}
          </div>
        </article>)}
      </section>;
    })}
  </section>;
}
