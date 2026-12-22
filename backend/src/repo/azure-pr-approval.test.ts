import { describe, expect, it } from 'vitest';
import type { AzureHttpGetter, AzureHttpResponse } from './azure-repo-lister.js';
import {
  approvalVoteBody,
  createAzureApprovalGateway,
  findMyReviewer,
  pullDetailUrl,
  reviewerVoteUrl,
  type AzureApprovalDeps,
} from './azure-pr-approval.js';
import type { AzurePrTarget } from './azure-pr-comments.js';

const TARGET: AzurePrTarget = {
  org: 'acme',
  project: 'Widgets',
  repo: 'core',
  pullRequestId: 42,
};

function resp(status: number, body: unknown = null): AzureHttpResponse {
  return { status, body };
}

const PROFILE = { id: 'profile-1', emailAddress: 'alice@example.com' };

/** Routes GETs by endpoint so each test can shape the identity / PR lookups. */
function router(routes: {
  profile?: AzureHttpResponse;
  connection?: AzureHttpResponse;
  detail?: AzureHttpResponse;
}): AzureHttpGetter {
  return async (url) => {
    if (url.includes('/profile/profiles/me')) {
      return routes.profile ?? resp(200, PROFILE);
    }
    if (url.includes('/_apis/connectionData')) {
      return routes.connection ?? resp(404);
    }
    return routes.detail ?? resp(200, {});
  };
}

function deps(overrides: Partial<AzureApprovalDeps> = {}): AzureApprovalDeps {
  return {
    token: async () => 'tok',
    httpGet: router({}),
    httpPut: async () => resp(200, {}),
    ...overrides,
  };
}

describe('approval helpers', () => {
  it('builds the reviewer vote url', () => {
    expect(reviewerVoteUrl(TARGET, 'user 1')).toBe(
      'https://dev.azure.com/acme/Widgets/_apis/git/repositories/core' +
        '/pullRequests/42/reviewers/user%201?api-version=7.1',
    );
  });

  it('builds the pull detail url', () => {
    expect(pullDetailUrl(TARGET)).toBe(
      'https://dev.azure.com/acme/Widgets/_apis/git/repositories/core' +
        '/pullRequests/42?api-version=7.1',
    );
  });

  it('builds the approval vote body', () => {
    expect(approvalVoteBody()).toEqual({ vote: 10 });
  });
});

describe('findMyReviewer', () => {
  const me = { id: 'id-1', uniqueName: 'alice@example.com' };

  it('returns null when there is no reviewers array', () => {
    expect(findMyReviewer({}, me)).toBeNull();
  });

  it('returns null when the identity is unknown', () => {
    expect(findMyReviewer({ reviewers: [{ id: 'x' }] }, null)).toBeNull();
  });

  it('skips reviewers without an id and matches by unique name', () => {
    const body = {
      reviewers: [
        { uniqueName: 'alice@example.com' },
        { id: 'ns-9', uniqueName: 'ALICE@example.com', vote: 5 },
      ],
    };
    expect(findMyReviewer(body, me)).toEqual({
      id: 'ns-9',
      uniqueName: 'ALICE@example.com',
      vote: 5,
    });
  });

  it('matches by id and defaults a missing vote to zero', () => {
    const body = { reviewers: [{ id: 'id-1' }] };
    expect(findMyReviewer(body, me)).toEqual({
      id: 'id-1',
      uniqueName: null,
      vote: 0,
    });
  });

  it('returns null when no reviewer matches', () => {
    const body = { reviewers: [{ id: 'other', uniqueName: 'bob@example.com' }] };
    expect(findMyReviewer(body, me)).toBeNull();
  });
});

describe('createAzureApprovalGateway', () => {
  it('reads the actual target ref and excludes similarly prefixed branch names', async () => {
    const calls: string[] = [];
    const gateway = createAzureApprovalGateway(deps({ httpGet: async (url) => {
      calls.push(url);
      return url.includes('/refs?') ? resp(200, { value: [
        { name: 'refs/heads/main-other', objectId: 'wrong' }, { name: 'refs/heads/main', objectId: 'base' },
      ] }) : resp(200, { status: 'active', lastMergeSourceCommit: { commitId: 'head' },
        lastMergeTargetCommit: { commitId: 'stale' }, targetRefName: 'refs/heads/main' });
    } }), TARGET);
    expect(await gateway.getRevisions!()).toEqual({ headSha: 'head', baseSha: 'base', targetBranch: 'main', active: true });
    expect(calls[1]).toContain('/refs?filter=heads%2Fmain');
  });
  it('pins a completed pull request to its final source head and merge target, without reading live refs', async () => {
    const calls: string[] = [];
    const gateway = createAzureApprovalGateway(deps({ httpGet: async (url) => {
      calls.push(url);
      return resp(200, { status: 'completed', lastMergeSourceCommit: { commitId: 'final' },
        lastMergeTargetCommit: { commitId: 'merged-into' }, targetRefName: 'refs/heads/main' });
    } }), TARGET);
    expect(await gateway.getRevisions!()).toEqual({ headSha: 'final', baseSha: 'merged-into', targetBranch: 'main', active: false });
    expect(calls).toHaveLength(1);
    await expect(gateway.getHeadSha()).rejects.toThrow('inactive');
  });
  it.each([
    { lastMergeSourceCommit: { commitId: '' }, lastMergeTargetCommit: { commitId: 'b' }, targetRefName: 'refs/heads/main' },
    { lastMergeSourceCommit: { commitId: 'h' }, targetRefName: 'refs/heads/main' },
    { lastMergeSourceCommit: { commitId: 'h' }, lastMergeTargetCommit: { commitId: 'b' }, targetRefName: 'main' },
    { lastMergeSourceCommit: { commitId: 'h' }, lastMergeTargetCommit: { commitId: 'b' } },
  ])('rejects unverifiable completed revisions %j', async (detail) => {
    const gateway = createAzureApprovalGateway(deps({ httpGet: async () => resp(200, { status: 'completed', ...detail }) }), TARGET);
    await expect(gateway.getRevisions!()).rejects.toThrow('completed Azure DevOps pull request');
  });
  it('still refuses abandoned pull requests', async () => {
    const gateway = createAzureApprovalGateway(deps({ httpGet: async () => resp(200, { status: 'abandoned',
      lastMergeSourceCommit: { commitId: 'h' }, targetRefName: 'refs/heads/main' }) }), TARGET);
    await expect(gateway.getRevisions!()).rejects.toThrow('inactive');
  });
  it.each([undefined, null, '', 'main', 'refs/heads/'])('rejects unverifiable target ref %j', async (targetRefName) => {
    const gateway = createAzureApprovalGateway(deps({ httpGet: router({ detail: resp(200, {
      status: 'active', lastMergeSourceCommit: { commitId: 'head' }, targetRefName,
    }) }) }), TARGET);
    await expect(gateway.getRevisions!()).rejects.toThrow('target branch');
  });
  it.each([resp(500), resp(200, null), resp(200, {}), resp(200, { value: [] }),
    resp(200, { value: [{ name: 'refs/heads/main' }] }), resp(200, { value: [{ name: 'refs/heads/main', objectId: '' }] })])(
    'rejects unverifiable target commits %j', async (refs) => {
      const gateway = createAzureApprovalGateway(deps({ httpGet: async (url) => url.includes('/refs?') ? refs : resp(200, {
        status: 'active', lastMergeSourceCommit: { commitId: 'head' }, targetRefName: 'refs/heads/main',
      }) }), TARGET);
      await expect(gateway.getRevisions!()).rejects.toThrow('target commit');
    },
  );
  const live = { status: 'active', lastMergeSourceCommit: { commitId: 'head' } };
  it('reads the current head without casting any vote', async () => {
    const gw = createAzureApprovalGateway(deps({
      httpGet: router({ detail: resp(200, live) }),
      httpPut: async () => { throw new Error('must not vote'); },
    }), TARGET);
    await expect(gw.getHeadSha()).resolves.toBe('head');
  });

  it.each([resp(500), resp(200, null), resp(200, {}), resp(200, { status: 'active' }),
    resp(200, { status: 'active', lastMergeSourceCommit: { commitId: '' } })])(
    'fails closed when head cannot be verified: %j', async (detail) => {
      const gw = createAzureApprovalGateway(deps({ httpGet: router({ detail }) }), TARGET);
      await expect(gw.getHeadSha()).rejects.toThrow('head could not be verified');
    },
  );

  it('blocks a changed head even when the old reviewer vote is approved', async () => {
    const gw = createAzureApprovalGateway(deps({
      httpGet: router({ detail: resp(200, {
        ...live, reviewers: [{ id: 'profile-1', vote: 10 }],
      }) }),
      httpPut: async () => { throw new Error('must not vote'); },
    }), TARGET);
    await expect(gw.approve('old')).rejects.toThrow('head changed');
    await expect(gw.approve('head')).resolves.toMatchObject({ alreadyApproved: true });
  });
  it.each([null, {}, { vote: 0 }, { vote: 10 }])('requires provider vote confirmation: %j', async (body) => {
    const gw = createAzureApprovalGateway(deps({
      httpGet: router({ detail: resp(200, live) }),
      httpPut: async () => resp(200, body),
    }), TARGET);
    if (body?.vote === 10) {
      await expect(gw.approve('head')).resolves.toMatchObject({ approved: true, alreadyApproved: false });
    } else {
      await expect(gw.approve('head')).rejects.toThrow('did not confirm');
    }
  });
  it('approves using the reviewer-list id and reports the reviewer', async () => {
    let sent: { url: string; token: string; body: unknown } | null = null;
    const gw = createAzureApprovalGateway(
      deps({
        httpGet: router({
          detail: resp(200, {
            reviewers: [
              { id: 'ns-id', uniqueName: 'alice@example.com', vote: 0 },
            ],
          }),
        }),
        httpPut: async (url, token, body) => {
          sent = { url, token, body };
          return resp(200, {});
        },
      }),
      TARGET,
    );
    await expect(gw.approve()).resolves.toEqual({
      approved: true,
      state: 'approved',
      alreadyApproved: false,
      reviewer: 'alice@example.com',
    });
    expect(sent).toEqual({
      url: reviewerVoteUrl(TARGET, 'ns-id'),
      token: 'tok',
      body: { vote: 10 },
    });
  });

  it('short-circuits when the reviewer already approved', async () => {
    let putCalls = 0;
    const gw = createAzureApprovalGateway(
      deps({
        httpGet: router({
          detail: resp(200, {
            reviewers: [
              { id: 'ns-id', uniqueName: 'alice@example.com', vote: 10 },
            ],
          }),
        }),
        httpPut: async () => {
          putCalls += 1;
          return resp(200, {});
        },
      }),
      TARGET,
    );
    await expect(gw.approve()).resolves.toEqual({
      approved: true,
      state: 'approved',
      alreadyApproved: true,
      reviewer: 'alice@example.com',
    });
    expect(putCalls).toBe(0);
  });

  it('reports already approved without a reviewer when no email is known', async () => {
    const gw = createAzureApprovalGateway(
      deps({
        httpGet: router({
          profile: resp(200, { id: 'profile-1' }),
          detail: resp(200, { reviewers: [{ id: 'profile-1', vote: 10 }] }),
        }),
      }),
      TARGET,
    );
    await expect(gw.approve()).resolves.toEqual({
      approved: true,
      state: 'approved',
      alreadyApproved: true,
    });
  });

  it('falls back to the connectionData identity when not yet a reviewer', async () => {
    let sent: string | null = null;
    const gw = createAzureApprovalGateway(
      deps({
        httpGet: router({
          detail: resp(200, { reviewers: [] }),
          connection: resp(200, { authenticatedUser: { id: 'conn-id' } }),
        }),
        httpPut: async (url) => {
          sent = url;
          return resp(200, {});
        },
      }),
      TARGET,
    );
    await expect(gw.approve()).resolves.toEqual({
      approved: true,
      state: 'approved',
      alreadyApproved: false,
      reviewer: 'alice@example.com',
    });
    expect(sent).toBe(reviewerVoteUrl(TARGET, 'conn-id'));
  });

  it('falls back to the profile id when connectionData has no identity', async () => {
    let sent: string | null = null;
    const gw = createAzureApprovalGateway(
      deps({
        httpGet: router({
          detail: resp(500),
          connection: resp(200, {}),
        }),
        httpPut: async (url) => {
          sent = url;
          return resp(200, {});
        },
      }),
      TARGET,
    );
    await gw.approve();
    expect(sent).toBe(reviewerVoteUrl(TARGET, 'profile-1'));
  });

  it('throws when not signed in', async () => {
    const gw = createAzureApprovalGateway(
      deps({ token: async () => null }),
      TARGET,
    );
    await expect(gw.approve()).rejects.toThrow(/Not signed in/);
  });

  it('throws when no reviewer identity can be resolved', async () => {
    const gw = createAzureApprovalGateway(
      deps({
        httpGet: router({
          profile: resp(200, { emailAddress: 'alice@example.com' }),
          connection: resp(404),
          detail: resp(200, { reviewers: [] }),
        }),
      }),
      TARGET,
    );
    await expect(gw.approve()).rejects.toThrow(/reviewer identity/);
  });

  it('throws when Azure returns an error status', async () => {
    const gw = createAzureApprovalGateway(
      deps({ httpPut: async () => resp(403) }),
      TARGET,
    );
    await expect(gw.approve()).rejects.toThrow(/HTTP 403/);
  });

  it('omits the reviewer when no email is available', async () => {
    const gw = createAzureApprovalGateway(
      deps({
        httpGet: router({
          profile: resp(200, { id: 'profile-1' }),
          detail: resp(200, { reviewers: [] }),
          connection: resp(200, { authenticatedUser: { id: 'conn-id' } }),
        }),
      }),
      TARGET,
    );
    await expect(gw.approve()).resolves.toEqual({
      approved: true,
      state: 'approved',
      alreadyApproved: false,
    });
  });
});
