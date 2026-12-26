import type { Repository, RepoCloneJob } from './types.js';
import type { ToastInput } from './toasts.js';

/** localStorage key for the folder new clones are created under. */
export const CLONE_PARENT_STORAGE_KEY = 'studio.cloneParentFolder';
const CLONE_POLL_MS = 2000;
/** Consecutive failed status checks before the tracker gives up. */
const MAX_POLL_FAILURES = 5;

/** The folder a checkout path sits in (`Q:\src\Manifest` → `Q:\src`), or null at a root. */
export function cloneParentFolder(path: string): string | null {
  const trimmed = path.trim().replace(/[\\/]+$/, '');
  const cut = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  if (cut <= 0) return null;
  const parent = trimmed.slice(0, cut);
  // `Q:` alone is a drive-relative path; keep the separator.
  return /^[A-Za-z]:$/.test(parent) ? `${parent}${trimmed[cut]}` : parent;
}

/** A new clone's folder under the remembered parent, named after the repository. */
export function defaultClonePath(parent: string | null, leaf: string): string {
  if (!parent?.trim() || !leaf) return '';
  const base = parent.trim();
  const separator = base.includes('\\') ? '\\' : '/';
  return /[\\/]$/.test(base) ? `${base}${leaf}` : `${base}${separator}${leaf}`;
}

export interface CloneTrackerDeps {
  getJob: (id: string) => Promise<RepoCloneJob>;
  notify: (input: ToastInput) => string;
  dismiss: (id: string) => void;
  schedule: (poll: () => void, ms: number) => void;
  /** The clone finished and the repository was added. */
  onAdded: (repository: Repository) => void;
}

/**
 * Follows a background clone after its dialog has closed: a progress toast
 * while git runs, then a success toast (and `onAdded`) or a sticky error with
 * git's reason. Transient status-check failures are retried a few times.
 */
export function trackRepoClone(job: RepoCloneJob, deps: CloneTrackerDeps): void {
  const progress = deps.notify({
    kind: 'info', title: `Cloning ${job.name}…`, durationMs: null, key: `clone:${job.id}`, record: false,
    message: `Into ${job.localPath}. You can keep working; you'll be told when it's ready.`,
  });
  let failures = 0;
  const poll = async () => {
    let current: RepoCloneJob;
    try {
      current = await deps.getJob(job.id);
      // A missing job is treated like a failed status check, never a crash.
      if (!current) throw new Error('Clone status unavailable');
      failures = 0;
    } catch {
      failures += 1;
      if (failures >= MAX_POLL_FAILURES) {
        deps.dismiss(progress);
        deps.notify({ kind: 'warning', title: `Lost track of cloning ${job.name}`,
          message: `Check ${job.localPath}, then refresh the repository list.` });
        return;
      }
      deps.schedule(() => void poll(), CLONE_POLL_MS);
      return;
    }
    if (current.status === 'cloning') {
      deps.schedule(() => void poll(), CLONE_POLL_MS);
      return;
    }
    deps.dismiss(progress);
    if (current.status === 'failed') {
      deps.notify({ kind: 'error', title: `Couldn't clone ${job.name}`, critical: true,
        message: current.error ?? 'git clone failed.' });
      return;
    }
    deps.notify({ kind: 'success', title: `${job.name} is ready`, message: `Cloned into ${job.localPath}.`, toast: true });
    if (current.repository) deps.onAdded(current.repository);
  };
  deps.schedule(() => void poll(), CLONE_POLL_MS);
}
