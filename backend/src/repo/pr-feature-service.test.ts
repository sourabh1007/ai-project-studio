import { describe, it, expect, vi } from 'vitest';
import { AppError, NotFoundError } from '../kernel/error-types.js';
import { createPrFeatureService } from './pr-feature-service.js';
import type { Repository } from './repo-contract.js';
import type { RemotePullRequest } from './remote-pr-contract.js';

const repo: Repository = {
  id: 'r1',
  provider: 'github',
  remoteUrl: 'https://github.com/acme/app.git',
  name: 'acme/app',
  localPath: 'C:/work/app',
  defaultBranch: 'main',
  createdAt: '2025-01-01T00:00:00.000Z',
};

const pull: RemotePullRequest = {
  provider: 'github',
  number: 12,
  title: 'Add login',
  url: 'https://github.com/acme/app/pull/12',
  sourceBranch: 'feature/login',
  author: 'Mona',
};

function harness(overrides: {
  provision?: (
    onStatus?: (status: { phase: 'preparing'; message: string }) => void,
  ) => Promise<{
    worktreePath: string;
    branch: string;
    tracksPullRequest: boolean;
    headSha: string;
  }>;
  getPull?: () => Promise<RemotePullRequest | null>;
  findByPull?: (repoId: string, pullNumber: number) => string | null;
  find?: (featureId: string) => { repoId: string; pull: { number: number } } | null;
  featureGet?: (id: string) => {
    id: string;
    name: string;
    description: string;
    createdAt: string;
    summary: string | null;
    repoId: string;
    checkoutPath: string | null;
  };
} = {}) {
  const created: unknown[] = [];
  const started: unknown[] = [];
  const provisioned: unknown[] = [];
  const refreshed: string[] = [];
  const attached: string[] = [];
  const removed: string[] = [];
  const checkoutPaths: Array<{ id: string; path: string | null }> = [];
  const existingFeature = {
    id: 'existing-f',
    name: 'PR #12: Add login',
    description: 'https://github.com/acme/app/pull/12',
    createdAt: '2025-01-01T00:00:00.000Z',
    summary: null,
    repoId: repo.id,
    checkoutPath: 'C:/wt/app-pr-12',
  };
  const svc = createPrFeatureService({
    repos: {
      get: (id) => {
        if (id !== repo.id) {
          throw new AppError('not_found', `Unknown repository: ${id}`);
        }
        return repo;
      },
    },
    listPulls: () => Promise.resolve([pull]),
    getPull: overrides.getPull ?? (() => Promise.resolve(pull)),
    provisionWorktree: (_repo, _pull, onStatus) => {
      provisioned.push(true);
      if (overrides.provision) return overrides.provision(onStatus as never);
      return Promise.resolve({
        worktreePath: 'C:/wt/app-pr-12',
        branch: 'pr-12',
        tracksPullRequest: false,
        headSha: 'provisionedsha',
      });
    },
    features: {
      create: (input) => {
        created.push(input);
        return {
          id: 'f1',
          name: input.name,
          description: input.description,
          createdAt: '2025-01-01T00:00:00.000Z',
          summary: null,
          repoId: input.repoId ?? null,
          checkoutPath: input.checkoutPath ?? null,
        };
      },
      get: overrides.featureGet ?? (() => existingFeature),
      setCheckoutPath: (id, path) => {
        checkoutPaths.push({ id, path });
        return { ...existingFeature, checkoutPath: path };
      },
    },
    reviews: {
      start: (input) => {
        started.push(input);
        return undefined as never;
      },
      findByPull: overrides.findByPull ?? (() => null),
      find: (overrides.find ?? (() => ({ repoId: repo.id, pull: { number: 12 } }))) as never,
      refresh: (featureId) => {
        refreshed.push(featureId);
        return { featureId } as never;
      },
      removeForFeature: (featureId) => {
        removed.push(featureId);
      },
    },
    onReviewFeatureCreated: (featureId) => attached.push(featureId),
  });
  return { svc, created, started, provisioned, refreshed, attached, removed, checkoutPaths, existingFeature };
}

describe('pr-feature-service', () => {
  it('snapshots separate import presets and defaults automatic review without changing checkout', async () => {
    const h = harness();
    const options = { autoReview: false, reviewOptions: {
      model: 'model-a', perspectiveIds: ['security'], skillIds: ['instruction'], businessContext: 'No data loss.',
    } };
    const first = h.svc.createFromPull('r1', 12, null, null, undefined, options);
    options.reviewOptions.skillIds.push('later');
    await first;
    await h.svc.createFromPull('r1', 13, null, null, undefined, options);
    const starts = h.started as Array<{ worktreePath: string; reviewBoardImport: { autoReview: boolean; options: typeof options.reviewOptions } }>;
    expect(starts[0]).toMatchObject({
      worktreePath: 'C:/wt/app-pr-12',
      reviewBoardImport: { autoReview: false, options: { ...options.reviewOptions, skillIds: ['instruction'] } },
    });
    expect(starts[1].reviewBoardImport.options.skillIds).toEqual(['instruction', 'later']);
    starts[0].reviewBoardImport.options.perspectiveIds.push('business');
    expect(starts[1].reviewBoardImport.options.perspectiveIds).toEqual(['security']);
  });

  it('does not replace imported review setup when reopened with different options', async () => {
    const h = harness({ findByPull: () => 'existing-f' });
    const result = await h.svc.createFromPull('r1', 12, null, null, undefined, {
      autoReview: false, reviewOptions: { model: 'other' },
    });
    expect(result.alreadyImported).toBe(true);
    expect(h.started).toEqual([]);
    expect(h.provisioned).toEqual([]);
  });
  it('lists pull requests for a repository', async () => {
    const { svc } = harness();
    expect(await svc.listPulls('r1')).toEqual([pull]);
  });

  it('propagates an unknown repository from listPulls', async () => {
    const { svc } = harness();
    await expect(svc.listPulls('nope')).rejects.toThrow(AppError);
  });

  describe('concurrent imports of one pull request', () => {
    const worktree = {
      worktreePath: 'C:/wt/app-pr-12',
      branch: 'pr-12',
      tracksPullRequest: false,
      headSha: 'sha',
    };

    it('joins the running import instead of provisioning a duplicate', async () => {
      let release!: () => void;
      let emit!: (m: string) => void;
      const { svc, created, provisioned, started } = harness({
        provision: (onStatus) => {
          emit = (message) => onStatus?.({ phase: 'preparing', message });
          return new Promise((resolve) => {
            release = () => resolve(worktree);
          });
        },
      });
      const first: string[] = [];
      const second: string[] = [];
      const a = svc.createFromPull('r1', 12, null, null, (s) => first.push(s.message), {
        autoReview: false, reviewOptions: { model: 'first-wins' },
      });
      await vi.waitFor(() => expect(provisioned).toHaveLength(1));
      emit('fetching');
      const b = svc.createFromPull('r1', 12, null, null, (s) => second.push(s.message), {
        autoReview: true, reviewOptions: { model: 'must-not-overwrite' },
      });
      const c = svc.createFromPull('r1', 12);
      emit('preparing');
      release();
      const [ra, rb, rc] = await Promise.all([a, b, c]);
      expect(provisioned).toHaveLength(1);
      expect(created).toHaveLength(1);
      expect(started).toHaveLength(1);
      expect(started[0]).toMatchObject({
        reviewBoardImport: { autoReview: false, options: { model: 'first-wins' } },
      });
      expect(ra.alreadyImported).toBe(false);
      expect(rb).toEqual({ feature: ra.feature, alreadyImported: true });
      expect(rc.alreadyImported).toBe(true);
      expect(first).toEqual(['fetching', 'preparing']);
      expect(second).toEqual(['fetching', 'preparing']);
    });

    it('shares a failure with joiners and lets a later attempt start fresh', async () => {
      let fail = true;
      let reject!: (e: Error) => void;
      const { svc, provisioned } = harness({
        provision: () =>
          fail
            ? new Promise((_, r) => {
                reject = r;
              })
            : Promise.resolve(worktree),
      });
      const a = svc.createFromPull('r1', 12);
      await vi.waitFor(() => expect(provisioned).toHaveLength(1));
      const b = svc.createFromPull('r1', 12);
      reject(new Error('fetch failed'));
      await expect(a).rejects.toThrow('fetch failed');
      await expect(b).rejects.toThrow('fetch failed');
      fail = false;
      await expect(svc.createFromPull('r1', 12)).resolves.toMatchObject({
        alreadyImported: false,
      });
      expect(provisioned).toHaveLength(2);
    });

    it('does not join imports of different pull requests', async () => {
      const { svc, provisioned } = harness();
      await Promise.all([svc.createFromPull('r1', 12), svc.createFromPull('r1', 13)]);
      expect(provisioned).toHaveLength(2);
    });
  });

  it('creates a feature in the PR worktree', async () => {
    const { svc, created, started, attached } = harness();
    const { feature, alreadyImported } = await svc.createFromPull('r1', 12);
    expect(alreadyImported).toBe(false);
    expect(attached).toEqual(['f1']);
    expect(feature).toMatchObject({
      name: 'PR #12: Add login',
      description: 'https://github.com/acme/app/pull/12',
      repoId: 'r1',
      checkoutPath: 'C:/wt/app-pr-12',
    });
    expect(created).toEqual([
      {
        name: 'PR #12: Add login',
        description: 'https://github.com/acme/app/pull/12',
        repoId: 'r1',
        checkoutPath: 'C:/wt/app-pr-12',
        parentFeatureId: null,
        parentGroupId: null,
      },
    ]);
    expect(started).toEqual([
      {
        featureId: 'f1',
        repoId: 'r1',
        pull,
        worktreePath: 'C:/wt/app-pr-12',
        headSha: 'provisionedsha',
        baseBranch: 'main',
        reviewBoardImport: { autoReview: true, options: {} },
      },
    ]);
  });

  it('nests the review under a parent feature when one is given', async () => {
    const { svc, created } = harness();
    await svc.createFromPull('r1', 12, 'parent-feat');
    expect(created).toEqual([
      {
        name: 'PR #12: Add login',
        description: 'https://github.com/acme/app/pull/12',
        repoId: 'r1',
        checkoutPath: 'C:/wt/app-pr-12',
        parentFeatureId: 'parent-feat',
        parentGroupId: null,
      },
    ]);
  });

  it('places the review inside a subcategory group when one is given', async () => {
    const { svc, created } = harness();
    await svc.createFromPull('r1', 12, 'parent-feat', 'grp-7');
    expect(created).toEqual([
      {
        name: 'PR #12: Add login',
        description: 'https://github.com/acme/app/pull/12',
        repoId: 'r1',
        checkoutPath: 'C:/wt/app-pr-12',
        parentFeatureId: null,
        parentGroupId: 'grp-7',
      },
    ]);
  });

  it('prefers the PR target branch over the repo default as the diff base', async () => {
    const { svc, started } = harness({
      getPull: () =>
        Promise.resolve({ ...pull, targetBranch: 'release/2.0' }),
    });
    await svc.createFromPull('r1', 12);
    expect(started).toEqual([
      {
        featureId: 'f1',
        repoId: 'r1',
        pull: { ...pull, targetBranch: 'release/2.0' },
        worktreePath: 'C:/wt/app-pr-12',
        headSha: 'provisionedsha',
        baseBranch: 'release/2.0',
        reviewBoardImport: { autoReview: true, options: {} },
      },
    ]);
  });

  it('starts the review with a null base branch when the repo has none', async () => {
    const started: unknown[] = [];
    const noBranch = createPrFeatureService({
      repos: { get: () => ({ ...repo, defaultBranch: null }) },
      listPulls: () => Promise.resolve([pull]),
      getPull: () => Promise.resolve(pull),
      provisionWorktree: () =>
        Promise.resolve({
          worktreePath: 'C:/wt/app-pr-12',
          branch: 'pr-12',
          tracksPullRequest: false,
          headSha: 'provisionedsha',
        }),
      features: {
        create: (input) => ({
          id: 'f1',
          name: input.name,
          description: input.description,
          createdAt: '2025-01-01T00:00:00.000Z',
          summary: null,
          repoId: input.repoId ?? null,
          checkoutPath: input.checkoutPath ?? null,
        }),
        get: () => {
          throw new Error('should not be called');
        },
        setCheckoutPath: () => {
          throw new Error('should not be called');
        },
      },
      reviews: {
        start: (input) => {
          started.push(input);
          return undefined as never;
        },
        findByPull: () => null,
        find: () => null,
        refresh: (featureId) => ({ featureId }) as never,
        removeForFeature: () => {},
      },
    });
    await noBranch.createFromPull('r1', 12);
    expect(started).toEqual([
      {
        featureId: 'f1',
        repoId: 'r1',
        pull,
        worktreePath: 'C:/wt/app-pr-12',
        headSha: 'provisionedsha',
        baseBranch: null,
        reviewBoardImport: { autoReview: true, options: {} },
      },
    ]);
  });

  it('reuses the existing review feature when the PR is already open', async () => {
    const { svc, created, started, provisioned, existingFeature } = harness({
      findByPull: () => 'existing-f',
    });
    const { feature, alreadyImported } = await svc.createFromPull('r1', 12);
    expect(feature).toBe(existingFeature);
    expect(alreadyImported).toBe(true);
    expect(created).toEqual([]);
    expect(started).toEqual([]);
    expect(provisioned).toEqual([]);
  });

  it('self-heals a stale review whose feature was deleted, then creates a fresh one', async () => {
    const { svc, created, started, provisioned, removed, attached } = harness({
      findByPull: () => 'stale-f',
      featureGet: () => {
        throw new NotFoundError('Unknown feature: stale-f');
      },
    });
    const { feature, alreadyImported } = await svc.createFromPull('r1', 12);
    // The orphaned review is dropped, then the PR is provisioned and created afresh.
    expect(removed).toEqual(['stale-f']);
    expect(alreadyImported).toBe(false);
    expect(provisioned).toEqual([true]);
    expect(created).toHaveLength(1);
    expect(started).toHaveLength(1);
    expect(attached).toEqual(['f1']);
    expect(feature).toMatchObject({ name: 'PR #12: Add login' });
  });

  it('propagates a non-not-found error from resolving an existing review feature', async () => {
    const { svc, removed } = harness({
      findByPull: () => 'existing-f',
      featureGet: () => {
        throw new AppError('conflict', 'boom');
      },
    });
    await expect(svc.createFromPull('r1', 12)).rejects.toThrow('boom');
    expect(removed).toEqual([]);
  });

  it('throws NotFound when the pull request does not exist', async () => {
    const { svc } = harness({ getPull: () => Promise.resolve(null) });
    await expect(svc.createFromPull('r1', 99)).rejects.toThrow(
      'Pull request #99 not found',
    );
  });

  it('propagates an unknown repository from createFromPull', async () => {
    const { svc } = harness();
    await expect(svc.createFromPull('nope', 12)).rejects.toThrow(AppError);
  });

  describe('convertToPrFeature', () => {
    it('converts the same feature in place, repoints its worktree and starts the review', async () => {
      const { svc, created, started, attached, checkoutPaths, provisioned } =
        harness({ find: () => null });
      const feature = await svc.convertToPrFeature('r1', 12, 'existing-f');
      // No child feature is created — the existing one is reused.
      expect(created).toEqual([]);
      expect(provisioned).toEqual([true]);
      expect(checkoutPaths).toEqual([
        { id: 'existing-f', path: 'C:/wt/app-pr-12' },
      ]);
      expect(feature).toMatchObject({
        id: 'existing-f',
        checkoutPath: 'C:/wt/app-pr-12',
      });
      expect(started).toEqual([
        {
          featureId: 'existing-f',
          repoId: 'r1',
          pull,
          worktreePath: 'C:/wt/app-pr-12',
          headSha: 'provisionedsha',
          baseBranch: 'main',
        },
      ]);
      expect(attached).toEqual(['existing-f']);
    });

    it('is idempotent when the feature is already a PR feature', async () => {
      const { svc, started, provisioned, checkoutPaths, existingFeature } =
        harness({ find: () => ({ repoId: repo.id, pull: { number: 12 } }) });
      const feature = await svc.convertToPrFeature('r1', 12, 'existing-f');
      expect(feature).toBe(existingFeature);
      expect(provisioned).toEqual([]);
      expect(started).toEqual([]);
      expect(checkoutPaths).toEqual([]);
    });

    it('throws NotFound when the pull request does not exist', async () => {
      const { svc } = harness({
        find: () => null,
        getPull: () => Promise.resolve(null),
      });
      await expect(
        svc.convertToPrFeature('r1', 99, 'existing-f'),
      ).rejects.toThrow('Pull request #99 not found');
    });

    it('propagates an unknown repository', async () => {
      const { svc } = harness({ find: () => null });
      await expect(
        svc.convertToPrFeature('nope', 12, 'existing-f'),
      ).rejects.toThrow(AppError);
    });

    it('prefers the PR target branch over the repo default as the diff base', async () => {
      const { svc, started } = harness({
        find: () => null,
        getPull: () => Promise.resolve({ ...pull, targetBranch: 'release/2.0' }),
      });
      await svc.convertToPrFeature('r1', 12, 'existing-f');
      expect((started[0] as { baseBranch: string }).baseBranch).toBe(
        'release/2.0',
      );
    });

    it('starts the review with a null base branch when the repo has none', async () => {
      const started: unknown[] = [];
      const svc = createPrFeatureService({
        repos: { get: () => ({ ...repo, defaultBranch: null }) },
        listPulls: () => Promise.resolve([pull]),
        getPull: () => Promise.resolve(pull),
        provisionWorktree: () =>
          Promise.resolve({
            worktreePath: 'C:/wt/app-pr-12',
            branch: 'pr-12',
            tracksPullRequest: false,
            headSha: 'provisionedsha',
          }),
        features: {
          create: () => {
            throw new Error('should not be called');
          },
          get: () => ({
            id: 'existing-f',
            name: 'Task',
            description: '',
            createdAt: '2025-01-01T00:00:00.000Z',
            summary: null,
            repoId: repo.id,
            checkoutPath: null,
          }),
          setCheckoutPath: (id, path) => ({
            id,
            name: 'Task',
            description: '',
            createdAt: '2025-01-01T00:00:00.000Z',
            summary: null,
            repoId: repo.id,
            checkoutPath: path,
          }),
        },
        reviews: {
          start: (input) => {
            started.push(input);
            return undefined as never;
          },
          findByPull: () => null,
          find: () => null,
          refresh: (featureId) => ({ featureId }) as never,
          removeForFeature: () => {},
        },
      });
      await svc.convertToPrFeature('r1', 12, 'existing-f');
      expect((started[0] as { baseBranch: string | null }).baseBranch).toBeNull();
    });
  });

  describe('pullLatest', () => {
    it('re-provisions the worktree from the remote and refreshes the review', async () => {
      const { svc, provisioned, refreshed } = harness();
      const result = await svc.pullLatest('f1');
      expect(provisioned).toEqual([true]);
      expect(refreshed).toEqual(['f1']);
      expect(result).toMatchObject({ featureId: 'f1' });
    });

    it('throws NotFound when the review does not exist', async () => {
      const { svc, provisioned } = harness({ find: () => null });
      await expect(svc.pullLatest('missing')).rejects.toThrow(
        'Code review is not available: missing',
      );
      expect(provisioned).toEqual([]);
    });

    it('throws NotFound when the pull request is gone from the remote', async () => {
      const { svc, provisioned } = harness({
        getPull: () => Promise.resolve(null),
      });
      await expect(svc.pullLatest('f1')).rejects.toThrow(
        'Pull request #12 not found',
      );
      expect(provisioned).toEqual([]);
    });
  });

  describe('merged or closed pull requests', () => {
    it('explains a merged PR instead of fetching it (pull latest)', async () => {
      const { svc, provisioned, refreshed } = harness({
        getPull: () => Promise.resolve({ ...pull, state: 'merged', closedAt: '2025-03-04T10:00:00Z' }),
      });
      await expect(svc.pullLatest('f1')).rejects.toThrow(
        /Pull request #12 was already merged on 2025-03-04, so there are no open changes left to review/,
      );
      expect(provisioned).toEqual([]);
      expect(refreshed).toEqual([]);
    });

    it('explains a merged PR without a date on import', async () => {
      const { svc, provisioned, created } = harness({
        getPull: () => Promise.resolve({ ...pull, state: 'merged' }),
      });
      await expect(svc.createFromPull('r1', 12)).rejects.toThrow(
        /^Pull request #12 was already merged, so/,
      );
      expect(provisioned).toEqual([]);
      expect(created).toEqual([]);
    });

    it('explains a closed PR on convert', async () => {
      const { svc, provisioned } = harness({
        getPull: () => Promise.resolve({ ...pull, state: 'closed', closedAt: '2025-05-06T00:00:00Z' }),
        find: () => null,
      });
      await expect(svc.convertToPrFeature('r1', 12, 'existing-f')).rejects.toThrow(
        "Pull request #12 was closed without merging on 2025-05-06, so it can't be reviewed.",
      );
      expect(provisioned).toEqual([]);
    });

    it('reviews an open PR normally', async () => {
      const { svc, refreshed } = harness({
        getPull: () => Promise.resolve({ ...pull, state: 'open' }),
      });
      await svc.pullLatest('f1');
      expect(refreshed).toEqual(['f1']);
    });
  });
});
