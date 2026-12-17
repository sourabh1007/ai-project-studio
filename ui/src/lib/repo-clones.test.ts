import { describe, expect, it, vi } from 'vitest';
import { cloneParentFolder, defaultClonePath, trackRepoClone, type CloneTrackerDeps } from './repo-clones.js';
import type { Repository, RepoCloneJob } from './types.js';

const repository = { id: 'repo-1', name: 'One/Manifest' } as Repository;
const job: RepoCloneJob = {
  id: 'job-1', name: 'One/Manifest', remoteUrl: 'https://dev.azure.com/o/One/_git/Manifest',
  localPath: 'Q:\\src\\Manifest', status: 'cloning', startedAt: 'now', finishedAt: null, error: null, repository: null,
};

describe('clone folder memory', () => {
  it.each([
    ['Q:\\src\\Manifest', 'Q:\\src'],
    ['Q:\\src\\Manifest\\', 'Q:\\src'],
    ['Q:\\Manifest', 'Q:\\'],
    ['/home/me/code/app', '/home/me/code'],
    ['/app', null],
    ['app', null],
  ])('takes the parent of %s', (path, parent) => {
    expect(cloneParentFolder(path)).toBe(parent);
  });

  it('builds the next clone path under the remembered folder', () => {
    expect(defaultClonePath('Q:\\src', 'Manifest')).toBe('Q:\\src\\Manifest');
    expect(defaultClonePath('Q:\\', 'Manifest')).toBe('Q:\\Manifest');
    expect(defaultClonePath('/home/me', 'app')).toBe('/home/me/app');
    expect(defaultClonePath(null, 'app')).toBe('');
    expect(defaultClonePath('  ', 'app')).toBe('');
    expect(defaultClonePath('/home/me', '')).toBe('');
  });
});

describe('trackRepoClone', () => {
  function setup(responses: Array<RepoCloneJob | Error>) {
    const polls: Array<() => void> = [];
    const deps: CloneTrackerDeps = {
      getJob: vi.fn(async () => {
        const next = responses.shift()!;
        if (next instanceof Error) throw next;
        return next;
      }),
      notify: vi.fn(() => 'toast-progress'),
      dismiss: vi.fn(),
      schedule: vi.fn((poll) => { polls.push(poll); }),
      onAdded: vi.fn(),
    };
    trackRepoClone(job, deps);
    const tick = async () => { polls.shift()!(); await new Promise((resolve) => setTimeout(resolve, 0)); };
    return { deps, tick, polls };
  }

  it('shows progress, keeps polling while cloning, then announces the added repository', async () => {
    const { deps, tick, polls } = setup([job, { ...job, status: 'done', repository }]);
    expect(deps.notify).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'info', title: 'Cloning One/Manifest…', durationMs: null, key: 'clone:job-1',
    }));
    await tick();
    expect(polls).toHaveLength(1);
    await tick();
    expect(deps.dismiss).toHaveBeenCalledWith('toast-progress');
    expect(deps.notify).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'success', title: 'One/Manifest is ready' }));
    expect(deps.onAdded).toHaveBeenCalledWith(repository);
    expect(polls).toHaveLength(0);
  });

  it('keeps a failed clone visible with git’s reason', async () => {
    const { deps, tick } = setup([{ ...job, status: 'failed', error: 'fatal: Authentication failed' }]);
    await tick();
    expect(deps.notify).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'error', critical: true, message: 'fatal: Authentication failed',
    }));
    expect(deps.onAdded).not.toHaveBeenCalled();
  });

  it('falls back to a generic reason and tolerates a finished job without a repository', async () => {
    const failed = setup([{ ...job, status: 'failed' }]);
    await failed.tick();
    expect(failed.deps.notify).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'git clone failed.' }));
    const done = setup([{ ...job, status: 'done' }]);
    await done.tick();
    expect(done.deps.onAdded).not.toHaveBeenCalled();
  });

  it('retries transient status failures, resets after a success, and gives up after repeated failures', async () => {
    const error = new Error('offline');
    const { deps, tick, polls } = setup([error, job, error, error, error, error, error]);
    for (let i = 0; i < 6; i += 1) await tick();
    expect(polls).toHaveLength(1);
    await tick();
    expect(polls).toHaveLength(0);
    expect(deps.dismiss).toHaveBeenCalledWith('toast-progress');
    expect(deps.notify).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'warning', title: 'Lost track of cloning One/Manifest' }));
  });

  it('treats a missing job response as a failed status check instead of crashing', async () => {
    const { deps, tick, polls } = setup([undefined as unknown as RepoCloneJob, { ...job, status: 'done', repository }]);
    await tick();
    expect(polls).toHaveLength(1);
    expect(deps.dismiss).not.toHaveBeenCalled();
    await tick();
    expect(deps.onAdded).toHaveBeenCalledWith(repository);
  });
});
