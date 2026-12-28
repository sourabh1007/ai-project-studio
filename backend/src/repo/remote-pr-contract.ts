import type { RepoProvider } from './repo-contract.js';

/**
 * An open pull request on a workspace repository's provider (GitHub / Azure
 * DevOps). The user picks one to review; the IDE then checks its branch out
 * into a dedicated git worktree and creates a feature whose sessions run there.
 */
export interface RemotePullRequest {
  provider: RepoProvider;
  /** Provider-native PR identifier (GitHub PR number / Azure pullRequestId). */
  number: number;
  title: string;
  /** Web URL of the pull request. */
  url: string;
  /**
   * The PR's description/body as authored, or null when the provider reports
   * none. Populated on single-PR fetch (`getPull`); list fetches leave it
   * undefined to stay lean. The problem-statement metasession distils this.
   */
  body?: string | null;
  /** Head/source branch name (no `refs/heads/` prefix). */
  sourceBranch: string;
  /**
   * Target/base branch the PR merges into (no `refs/heads/` prefix), or null
   * when the provider did not report it. This is the branch the review diffs
   * against; it is preferred over the repository's default branch because a PR
   * may target a release/feature branch rather than the repo default.
   */
  targetBranch?: string | null;
  /** Author's display name or login, when known. */
  author: string | null;
  /**
   * Author's provider-native handle — the GitHub login (git username) or the
   * Azure DevOps unique name (email). Null when the provider doesn't expose it.
   * This is the stable identity the "team" roster is configured against, since
   * users know teammates by their git username rather than a mutable display
   * name.
   */
  authorLogin?: string | null;
  /**
   * ISO-8601 timestamp of when the pull request was opened, when the provider
   * reports it (GitHub `createdAt`, Azure `creationDate`). Null when unknown.
   * The UI uses this to show how long a PR has been in review.
   */
  createdAt?: string | null;
  /**
   * URL of the author's avatar image, when the provider exposes one. For GitHub
   * this is derived from the author's login (`https://github.com/<login>.png`);
   * for Azure DevOps it is the identity `imageUrl`. Null when unknown.
   */
  authorAvatarUrl?: string | null;
  /** True when the authenticated IDE user opened this pull request. */
  isAuthor?: boolean;
  /** True when the authenticated IDE user is a requested reviewer. */
  isReviewer?: boolean;
  /**
   * Lifecycle state from the provider, when reported (single-PR fetches):
   * `merged` (GitHub MERGED / Azure completed), `closed` (GitHub CLOSED /
   * Azure abandoned) or `open`. Merged/closed PRs can't be reviewed because
   * their source branch is usually gone.
   */
  state?: PullState;
  /** ISO-8601 time the PR was merged or closed, when the provider reports it. */
  closedAt?: string | null;
}

export type PullState = 'open' | 'merged' | 'closed';

/** Which subset of a repository's pull requests to list. */
export type PullFilter = 'mine' | 'assigned' | 'all';
