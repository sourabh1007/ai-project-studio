import { describe, expect, it, vi } from 'vitest';
import { createCloneJobs, type CloneJobsDeps } from './clone-jobs.js';
import { createIdGenerator } from '../kernel/id-generator.js';
import { createClock } from '../kernel/clock.js';
import type { CreateRepositoryInput, Repository } from './repo-contract.js';

const input = {
  provider: 'azure-devops' as const,
  remoteUrl: 'https://dev.azure.com/org/One/_git/Manifest',
  name: 'One/Manifest',
  defaultBranch: 'main',
  localPath: ' Q:\\src\\Manifest ',
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function setup(overrides: Partial<CloneJobsDeps> = {}) {
  let n = 0;
  let t = Date.parse('2026-12-09T00:00:00.000Z');
  const clone = deferred<CreateRepositoryInput>();
  const deps: CloneJobsDeps = {
    provision: vi.fn(() => clone.promise),
    create: vi.fn((created: CreateRepositoryInput): Repository => ({
      ...created, id: 'repo-1', defaultBranch: created.defaultBranch ?? null, createdAt: 'now',
    })),
    afterCreate: vi.fn(),
    pathExists: vi.fn(() => false),
    ids: createIdGenerator(() => `job-${(n += 1)}`),
    clock: createClock(() => (t += 1000)),
    ...overrides,
  };
  return { jobs: createCloneJobs(deps), deps, clone };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('clone jobs', () => {
  it('returns a running job at once, then records the added repository', async () => {
    const { jobs, deps, clone } = setup();
    const job = jobs.start(input);
    expect(job).toMatchObject({ id: 'job-1', status: 'cloning', localPath: 'Q:\\src\\Manifest', repository: null });
    expect(deps.provision).toHaveBeenCalledWith({ ...input, localPath: 'Q:\\src\\Manifest', mode: 'clone' });
    const created = { ...input, localPath: 'Q:\\src\\Manifest' };
    clone.resolve(created);
    await flush();
    expect(jobs.get('job-1')).toMatchObject({ status: 'done', error: null, repository: { id: 'repo-1' } });
    expect(jobs.get('job-1').finishedAt).not.toBeNull();
    expect(deps.create).toHaveBeenCalledWith(created);
    expect(deps.afterCreate).toHaveBeenCalledWith(expect.objectContaining({ id: 'repo-1' }));
    expect(jobs.list()).toHaveLength(1);
  });

  it('reports clone failures on the job without creating a repository', async () => {
    const { jobs, deps, clone } = setup();
    jobs.start(input);
    clone.reject(new Error('fatal: repository not found'));
    await flush();
    expect(jobs.get('job-1')).toMatchObject({ status: 'failed', error: 'fatal: repository not found' });
    expect(deps.create).not.toHaveBeenCalled();
  });

  it('stringifies non-Error failures and keeps a repository added when context setup throws', async () => {
    const failing = setup({ provision: vi.fn(() => Promise.reject('disk full')) });
    failing.jobs.start(input);
    await flush();
    expect(failing.jobs.get('job-1').error).toBe('disk full');
    const throwing = setup({ afterCreate: vi.fn(() => { throw new Error('context'); }) });
    throwing.jobs.start(input);
    throwing.clone.resolve({ ...input });
    await flush();
    expect(throwing.jobs.get('job-1').status).toBe('done');
  });

  it('rejects knowable problems synchronously', () => {
    const { jobs } = setup();
    expect(() => jobs.start({ ...input, localPath: '  ' })).toThrow('A local folder path is required.');
    jobs.start(input);
    expect(() => jobs.start({ ...input, localPath: 'q:/src/manifest/' })).toThrow('already running');
    const existing = setup({ pathExists: () => true });
    expect(() => existing.jobs.start(input)).toThrow('Target path already exists');
  });

  it('keeps only the most recent finished jobs and rejects unknown ids', async () => {
    const { jobs } = setup({ provision: vi.fn(() => Promise.reject(new Error('x'))), retainFinished: 1 });
    jobs.start({ ...input, localPath: 'a' });
    jobs.start({ ...input, localPath: 'b' });
    await flush();
    expect(jobs.list().map((job) => job.localPath)).toEqual(['b']);
    expect(() => jobs.get('job-1')).toThrow('Unknown clone job: job-1');
  });
});
