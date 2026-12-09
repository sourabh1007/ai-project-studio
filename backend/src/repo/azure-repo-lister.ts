import {
  AuthRequiredError,
  ProviderError,
  ValidationError,
} from '../kernel/error-types.js';
import type { RemoteRepo } from './remote-repo-contract.js';

export interface AzureHttpResponse {
  status: number;
  body: unknown;
}

/** Performs an authenticated GET against the Azure DevOps REST API. */
export type AzureHttpGetter = (
  url: string,
  token: string,
) => Promise<AzureHttpResponse>;

/**
 * Performs an authenticated POST against the Azure DevOps REST API, sending
 * `body` as JSON. Used to create pull-request comment threads.
 */
export type AzureHttpPoster = (
  url: string,
  token: string,
  body: unknown,
) => Promise<AzureHttpResponse>;

/**
 * Performs an authenticated PATCH against the Azure DevOps REST API, sending
 * `body` as JSON. Used to resolve / reopen a pull-request comment thread.
 */
export type AzureHttpPatcher = (
  url: string,
  token: string,
  body: unknown,
) => Promise<AzureHttpResponse>;

/** Performs an authenticated PUT against the Azure DevOps REST API. */
export type AzureHttpPutter = (
  url: string,
  token: string,
  body: unknown,
) => Promise<AzureHttpResponse>;

/** Performs an authenticated DELETE against the Azure DevOps REST API. */
export type AzureHttpDeleter = (
  url: string,
  token: string,
) => Promise<AzureHttpResponse>;

/** Resolves the cached OAuth bearer token for an organization, or null. */
export type AzureTokenGetter = (org: string) => Promise<string | null>;

interface AdoProjectRef {
  name?: string;
}

interface AdoRepository {
  name?: string;
  project?: AdoProjectRef | null;
  defaultBranch?: string | null;
  remoteUrl?: string | null;
  webUrl?: string | null;
  isDisabled?: boolean | null;
}

export interface AzureRepoLocation {
  org: string | null;
  project: string | null;
  repo: string | null;
}

const API_VERSION = '7.1';

/**
 * Resolves a user-entered Azure DevOps organization field. Accepts a bare org
 * name and both Azure Repos URL shapes:
 * `https://dev.azure.com/{org}/{project}/_git/{repo}` and
 * `https://{org}.visualstudio.com/{project}/_git/{repo}`.
 */
export function parseAzureRepoLocation(
  input: string | null | undefined,
): AzureRepoLocation {
  const raw = (input ?? '').trim();
  if (!raw) {
    return { org: null, project: null, repo: null };
  }

  const looksLikeUrl =
    raw.includes('://') || raw.includes('/') || raw.includes('.');
  if (!looksLikeUrl) {
    return { org: raw, project: null, repo: null };
  }

  let url: URL;
  try {
    url = new URL(raw.includes('://') ? raw : `https://${raw}`);
  } catch {
    return { org: raw, project: null, repo: null };
  }

  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split('/').filter(Boolean).map((part) => {
    try { return decodeURIComponent(part); } catch { return part; }
  });
  const gitIndex = segments.indexOf('_git');
  const repo = gitIndex >= 0 ? (segments[gitIndex + 1] ?? null) : null;
  if (host.endsWith('.visualstudio.com')) {
    return {
      org: host.split('.')[0] || null,
      project: gitIndex > 0 ? segments[gitIndex - 1] : gitIndex === 0 ? repo : segments[0] ?? null,
      repo,
    };
  }
  return {
    org: segments[0] ?? null,
    project: gitIndex > 1 ? segments[gitIndex - 1] : gitIndex === 1 ? repo : segments[1] ?? null,
    repo,
  };
}

/**
 * REST URL that lists every git repository across every project in an
 * organization. Unlike the projects endpoint this is not paginated — Azure
 * DevOps returns the full set in a single response — so one call enumerates the
 * whole organization.
 */
export function repositoriesUrl(org: string): string {
  return (
    `https://dev.azure.com/${encodeURIComponent(org)}/_apis/git/repositories` +
    `?api-version=${API_VERSION}`
  );
}

/**
 * The HTTPS clone URL of a repository, used as a fallback when Azure DevOps does
 * not return a `webUrl`. Mirrors the browser-facing
 * `dev.azure.com/{org}/{project}/_git/{repo}` shape (no `user@` prefix).
 */
export function repoCloneUrl(
  org: string,
  project: string,
  repo: string,
): string {
  return `https://dev.azure.com/${encodeURIComponent(
    org,
  )}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repo)}`;
}

function stripRefsHeads(ref: string): string {
  return ref.startsWith('refs/heads/')
    ? ref.slice('refs/heads/'.length)
    : ref;
}

function extractValue<T>(body: unknown): T[] {
  if (
    body &&
    typeof body === 'object' &&
    Array.isArray((body as { value?: unknown }).value)
  ) {
    return (body as { value: T[] }).value;
  }
  return [];
}

/**
 * Lists every git repository in an Azure DevOps organization, one
 * {@link RemoteRepo} per repository. A single project can hold many repositories
 * (and a repository is rarely named after its project), so enumerating projects
 * alone misses most repos — this queries the org-wide repositories endpoint so
 * repos like `CosmosDB/geneva_config` are found. Each repo is labelled
 * `project/repo` for disambiguation, since repository names can collide across
 * projects. The OAuth token GCM already cached (via {@link AzureTokenGetter}) is
 * used as a bearer credential; both the token source and HTTP transport are
 * injected for testing.
 */
export async function listAzureRepos(
  deps: { token: AzureTokenGetter; httpGet: AzureHttpGetter },
  org: string,
): Promise<RemoteRepo[]> {
  const location = parseAzureRepoLocation(org);
  const trimmed = location.org;
  if (!trimmed) {
    throw new ValidationError('Enter an Azure DevOps organization to load repositories.');
  }
  const token = await deps.token(trimmed);
  if (!token) {
    throw new AuthRequiredError(
      `Studio could not obtain a usable Azure DevOps credential for organization "${trimmed}". Other organizations may still be connected. Check the organization (not the project), or paste the full repository URL, then sign in for that organization.`,
      'azure-devops',
    );
  }

  const target = location.project
    ? `https://dev.azure.com/${encodeURIComponent(trimmed)}/${encodeURIComponent(location.project)}/_apis/git/repositories${location.repo ? `/${encodeURIComponent(location.repo)}` : ''}?api-version=${API_VERSION}`
    : repositoriesUrl(trimmed);
  const res = await deps.httpGet(target, token);
  if (res.status === 401) {
    throw new AuthRequiredError(
      `Your Azure DevOps sign-in for organization "${trimmed}" was rejected. Check the organization or repository URL and sign in with the account that has access.`,
      'azure-devops',
    );
  }
  if (res.status === 403) {
    throw new ProviderError(
      `Azure DevOps denied repository access in organization "${trimmed}". Your signed-in account may differ from your browser account. Check project/repository permissions or sign in with a different account.`,
    );
  }
  if (res.status === 404) {
    throw new ProviderError(
      `Azure DevOps location "${[trimmed, location.project, location.repo].filter(Boolean).join('/')}" was not found or you do not have access. Check the organization, project and repository URL.`,
    );
  }
  if (res.status !== 200) {
    throw new ProviderError(
      `Could not load Azure DevOps repositories (HTTP ${res.status}). Please try again.`,
    );
  }

  const repos: RemoteRepo[] = [];
  for (const repo of location.repo ? [res.body as AdoRepository] : extractValue<AdoRepository>(res.body)) {
    const name = repo?.name;
    const project = repo?.project?.name;
    if (!name || !project || repo.isDisabled) {
      continue;
    }
    const webUrl = repo.webUrl?.trim();
    // The listing is scoped to the requested org; a link under another org
    // name (renamed or legacy org) must not become the clone URL.
    const remoteUrl =
      webUrl && parseAzureRepoLocation(webUrl).org?.toLowerCase() === trimmed.toLowerCase()
        ? webUrl
        : repoCloneUrl(trimmed, project, name);
    repos.push({
      provider: 'azure-devops',
      name: `${project}/${name}`,
      remoteUrl,
      defaultBranch: repo.defaultBranch
        ? stripRefsHeads(repo.defaultBranch)
        : null,
    });
  }
  repos.sort((a, b) => a.name.localeCompare(b.name));
  return repos;
}
