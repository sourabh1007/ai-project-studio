/**
 * Builds "compare this branch" links for the hosting service behind a git remote,
 * so a reviewed branch can be opened in Azure DevOps or GitHub. Returns null for
 * remotes it does not recognise.
 */
export interface CompareLink {
  provider: 'azure-devops' | 'github';
  url: string;
}

function trimGit(value: string): string {
  return value.replace(/\.git$/i, '').replace(/\/+$/, '');
}

/** The web URL of the repository behind `remote`, or null if unrecognised. */
export function repositoryWebUrl(remote: string): { provider: CompareLink['provider']; url: string } | null {
  const value = remote.trim();
  let match = /^https?:\/\/(?:[^@/]+@)?dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/?#]+)/i.exec(value);
  if (match) return { provider: 'azure-devops', url: `https://dev.azure.com/${match[1]}/${match[2]}/_git/${trimGit(match[3])}` };
  match = /^https?:\/\/(?:[^@/]+@)?([^./]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/?#]+)/i.exec(value);
  if (match) return { provider: 'azure-devops', url: `https://dev.azure.com/${match[1]}/${match[2]}/_git/${trimGit(match[3])}` };
  match = /^(?:ssh:\/\/)?[^@]+@(?:ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com):(?:\d+\/)?v3\/([^/]+)\/([^/]+)\/([^/]+)$/i.exec(value);
  if (match) return { provider: 'azure-devops', url: `https://dev.azure.com/${match[1]}/${match[2]}/_git/${trimGit(match[3])}` };
  match = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(value);
  if (match) return { provider: 'github', url: `https://github.com/${match[1]}/${match[2]}` };
  return null;
}

/** A branch-vs-base compare link, or null when the remote is unrecognised. */
export function compareLink(remote: string, base: string, branch: string): CompareLink | null {
  const repo = repositoryWebUrl(remote);
  if (!repo) return null;
  if (repo.provider === 'azure-devops') {
    const params = new URLSearchParams({ baseVersion: `GB${base}`, targetVersion: `GB${branch}` });
    return { provider: repo.provider, url: `${repo.url}/branchCompare?${params.toString()}` };
  }
  return { provider: repo.provider, url: `${repo.url}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branch)}` };
}
