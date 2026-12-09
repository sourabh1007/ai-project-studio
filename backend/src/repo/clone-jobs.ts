import { NotFoundError, ValidationError } from '../kernel/error-types.js';
import type { Clock } from '../kernel/clock.js';
import type { IdGenerator } from '../kernel/id-generator.js';
import type { CreateRepositoryInput, Repository } from './repo-contract.js';
import type { ProvisionRepoInput } from './repo-provisioner.js';

export type CloneJobStatus = 'cloning' | 'done' | 'failed';

/** A clone running (or finished) in the background; polled by the UI. */
export interface CloneJob {
  id: string;
  name: string;
  remoteUrl: string;
  localPath: string;
  status: CloneJobStatus;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  /** The added repository once the clone succeeded. */
  repository: Repository | null;
}

export interface CloneJobsDeps {
  /** Clones into the target path and yields the repository to create. */
  provision: (input: ProvisionRepoInput) => Promise<CreateRepositoryInput>;
  create: (input: CreateRepositoryInput) => Repository;
  /** Post-create hooks (e.g. repository context generation). */
  afterCreate: (repository: Repository) => void;
  pathExists: (path: string) => boolean;
  ids: IdGenerator;
  clock: Clock;
  /** Finished jobs kept for late pollers. */
  retainFinished?: number;
}

export interface CloneJobs {
  /** Validates and starts a clone, returning at once with the running job. */
  start(input: Omit<ProvisionRepoInput, 'mode'>): CloneJob;
  get(id: string): CloneJob;
  list(): CloneJob[];
}

const DEFAULT_RETAINED = 20;

function samePath(a: string, b: string): boolean {
  const normalize = (path: string) => path.trim().replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
  return normalize(a) === normalize(b);
}

/**
 * Runs `git clone` outside the request: a large repository can take minutes,
 * which used to hold the Add-repository dialog (and the HTTP request) open.
 * Failures that are knowable up front (missing path, target exists, a clone
 * already running into the same folder) are rejected synchronously so the
 * dialog can show them; everything else is reported on the job.
 */
export function createCloneJobs(deps: CloneJobsDeps): CloneJobs {
  const jobs = new Map<string, CloneJob>();
  const retain = deps.retainFinished ?? DEFAULT_RETAINED;

  const update = (id: string, patch: Partial<CloneJob>) => {
    jobs.set(id, { ...jobs.get(id)!, ...patch });
    const finished = [...jobs.values()].filter((job) => job.status !== 'cloning');
    for (const job of finished.slice(0, Math.max(0, finished.length - retain))) jobs.delete(job.id);
  };

  return {
    start(input) {
      const localPath = input.localPath.trim();
      if (!localPath) throw new ValidationError('A local folder path is required.');
      if ([...jobs.values()].some((job) => job.status === 'cloning' && samePath(job.localPath, localPath))) {
        throw new ValidationError(`A clone into ${localPath} is already running.`);
      }
      if (deps.pathExists(localPath)) {
        throw new ValidationError(
          `Target path already exists: ${localPath}. Choose an empty path or attach it as an existing checkout.`,
        );
      }
      const job: CloneJob = {
        id: deps.ids.next(),
        name: input.name,
        remoteUrl: input.remoteUrl,
        localPath,
        status: 'cloning',
        startedAt: deps.clock.isoNow(),
        finishedAt: null,
        error: null,
        repository: null,
      };
      jobs.set(job.id, job);
      void (async () => {
        let repository: Repository;
        try {
          repository = deps.create(await deps.provision({ ...input, localPath, mode: 'clone' }));
        } catch (error) {
          update(job.id, {
            status: 'failed',
            error: error instanceof Error ? error.message : String(error),
            finishedAt: deps.clock.isoNow(),
          });
          return;
        }
        update(job.id, { status: 'done', repository, finishedAt: deps.clock.isoNow() });
        try {
          deps.afterCreate(repository);
        } catch {
          // The repository is added; its context is regenerated on demand.
        }
      })();
      return job;
    },
    get(id) {
      const job = jobs.get(id);
      if (!job) throw new NotFoundError(`Unknown clone job: ${id}`);
      return job;
    },
    list() {
      return [...jobs.values()];
    },
  };
}
