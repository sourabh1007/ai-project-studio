import type { GhRunner } from '../github-auth/github-auth-service.js';
import type {
  RemotePullRequest,
  PullFilter,
  PullState,
} from './remote-pr-contract.js';

interface GhReviewRequest {
  login?: string;
  slug?: string;
}

interface GhPullJson {
  number?: number;
  title?: string;
  url?: string;
  headRefName?: string;
  baseRefName?: string;
  body?: string;
  createdAt?: string;
  author?: { login?: string; name?: string } | null;
  reviewRequests?: GhReviewRequest[] | null;
  state?: string;
  mergedAt?: string | null;
  closedAt?: string | null;
}

/** The `--json` fields requested from `gh` for a pull request. */
const PULL_JSON_FIELDS =
  'number,title,url,headRefName,baseRefName,createdAt,author,reviewRequests,body';

/** Single-PR fetch also pulls the lifecycle state so merged/closed PRs are explained. */
const PULL_VIEW_JSON_FIELDS = `${PULL_JSON_FIELDS},state,mergedAt,closedAt`;

function mapGithubState(state: string | undefined): PullState | undefined {
  const value = state?.toUpperCase();
  if (value === 'MERGED') return 'merged';
  if (value === 'CLOSED') return 'closed';
  if (value === 'OPEN') return 'open';
  return undefined;
}

function mapPull(item: GhPullJson, currentUser?: string): RemotePullRequest | null {
  const number = item?.number;
  const sourceBranch = item?.headRefName;
  if (typeof number !== 'number' || !sourceBranch) {
    return null;
  }
  const login = item.author?.login ?? null;
  const author = item.author?.name || login || null;
  const me = currentUser?.toLowerCase();
  const isAuthor = me != null && login != null && login.toLowerCase() === me;
  const isReviewer =
    me != null &&
    (item.reviewRequests ?? []).some(
      (r) => (r.login ?? '').toLowerCase() === me,
    );
  return {
    provider: 'github',
    number,
    title: item.title ?? `PR #${number}`,
    url: item.url ?? '',
    sourceBranch,
    targetBranch: item.baseRefName ?? null,
    author,
    authorLogin: login,
    createdAt: item.createdAt ?? null,
    authorAvatarUrl: login ? `https://github.com/${login}.png` : null,
    isAuthor,
    isReviewer,
    ...(mapGithubState(item.state) ? { state: mapGithubState(item.state) } : {}),
    ...(item.mergedAt || item.closedAt ? { closedAt: item.mergedAt || item.closedAt } : {}),
    ...(item.body === undefined
      ? {}
      : { body: item.body.trim() ? item.body : null }),
  };
}

/** Parses the JSON array `gh pr list --json ...` writes to stdout. */
export function parseGithubPulls(
  stdout: string,
  currentUser?: string,
): RemotePullRequest[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) {
    return [];
  }
  const pulls: RemotePullRequest[] = [];
  for (const item of parsed as GhPullJson[]) {
    const pull = mapPull(item, currentUser);
    if (pull) {
      pulls.push(pull);
    }
  }
  return pulls;
}

/** Parses the single JSON object `gh pr view --json ...` writes to stdout. */
export function parseGithubPull(stdout: string): RemotePullRequest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') {
    return null;
  }
  return mapPull(parsed as GhPullJson);
}

/**
 * Lists the open pull requests of a GitHub repository via the `gh` CLI (the same
 * login the IDE already uses). `repo` is the `owner/name` slug. The runner is
 * injected so this stays testable. When `currentUser` is supplied each PR is
 * flagged as authored-by / review-requested-of that login so the UI can group
 * them into "My PRs" / "Assigned to me".
 */
export async function listGithubPulls(
  run: GhRunner,
  repo: string,
  opts: { limit?: number; currentUser?: string; filter?: PullFilter } = {},
): Promise<RemotePullRequest[]> {
  const limit = opts.limit ?? 100;
  const filter = opts.filter ?? 'all';
  const scope: string[] =
    filter === 'mine'
      ? ['--state', 'open', '--author', '@me']
      : filter === 'assigned'
        ? ['--search', 'is:open review-requested:@me']
        : ['--state', 'open'];
  const res = await run([
    'pr',
    'list',
    '--repo',
    repo,
    ...scope,
    '--limit',
    String(limit),
    '--json',
    PULL_JSON_FIELDS,
  ]);
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || 'Failed to list pull requests');
  }
  return parseGithubPulls(res.stdout, opts.currentUser);
}

/** Fetches a single GitHub pull request by number, or null when not found. */
export async function getGithubPull(
  run: GhRunner,
  repo: string,
  number: number,
): Promise<RemotePullRequest | null> {
  const res = await run([
    'pr',
    'view',
    String(number),
    '--repo',
    repo,
    '--json',
    PULL_VIEW_JSON_FIELDS,
  ]);
  if (res.code !== 0) {
    return null;
  }
  return parseGithubPull(res.stdout);
}
