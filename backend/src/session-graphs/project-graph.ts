import { posix } from 'node:path';
import { isTestProjectName } from '../pr-review/pr-review-parser.js';

/** A project file in the repository and the projects it references (repo-relative, `/`-separated). */
export interface ScannedProject {
  path: string;
  references: string[];
}

/** Why a project is in the Code graph: it was changed, or it depends on a changed project. */
export type ImpactRole = 'changed' | 'impacted';

export interface ImpactProject {
  /** The project file's repo-relative path; stable id for the graph. */
  id: string;
  name: string;
  role: ImpactRole;
  /** 0 for changed projects; otherwise how many references away from a change. */
  depth: number;
  /** The project this one references that brought it into the graph (one step closer to the change). */
  via: string | null;
  test: boolean;
  /** Changed files inside this project (changed projects only). */
  changedFiles: string[];
  /** How many projects in the repository reference this one. */
  dependents: number;
  /** Changed code (Type.Member or Type) this project uses (affected projects only). */
  uses: string[];
  /** How many of this project's files use the changed code. */
  usageFiles: number;
}

/** `from` references (depends on) `to`. */
export interface ImpactEdge {
  from: string;
  to: string;
}

export interface ProjectImpact {
  projects: ImpactProject[];
  edges: ImpactEdge[];
  /** Projects found in the repository. */
  totalProjects: number;
  /** Impacted projects left out to keep the graph readable. */
  hiddenImpacted: number;
  /** Changed files outside every project (docs, pipelines, root files). */
  unmappedFiles: string[];
  /** The changed code looked for in dependent projects (Type.Member or Type). */
  symbols: string[];
}

/** Files that mention a changed type, and which one (see changedSymbols). */
export interface ImpactUsages {
  symbols: string[];
  files: ReadonlyArray<{ path: string; symbol: string }>;
}

const PROJECT_REFERENCE = /<ProjectReference\b[^>]*?\bInclude\s*=\s*"([^"]+)"/gi;
const PROJECT_FILE = /\.(cs|fs|vb)proj$/i;

/** Whether a path is an MSBuild project file the Code graph understands. */
export function isProjectFile(path: string): boolean {
  return PROJECT_FILE.test(path);
}

/**
 * The projects a project file references through `<ProjectReference
 * Include="…">`. Relative references resolve to repo-relative paths.
 * References through MSBuild properties (`$(RepoRoot)\Core\Core.csproj`)
 * cannot be evaluated statically, so they are kept as a path suffix prefixed
 * with `*` + `/` (`Core/Core.csproj`) and matched against the repository's
 * real project paths later. References outside the repository are ignored.
 */
export function parseProjectReferences(xml: string, projectPath: string): string[] {
  const dir = posix.dirname(projectPath);
  const references = new Set<string>();
  for (const match of xml.matchAll(PROJECT_REFERENCE)) {
    const raw = match[1].trim().replace(/\\/g, '/');
    if (raw.includes('$(')) {
      const suffix = raw.slice(raw.lastIndexOf(')') + 1).replace(/^\/+/, '');
      if (isProjectFile(suffix) && !suffix.split('/').includes('..')) references.add(`${ANY_ROOT}${posix.normalize(suffix)}`);
      continue;
    }
    if (!raw) continue;
    const resolved = posix.normalize(posix.join(dir, raw));
    if (resolved.startsWith('../') || resolved === '..') continue;
    references.add(resolved);
  }
  return [...references];
}

/** Marks a reference that is only known by its path suffix (see {@link parseProjectReferences}). */
export const ANY_ROOT = '*/';

/** A project's display name: its file name without the extension. */
export function projectName(path: string): string {
  return posix.basename(path).replace(PROJECT_FILE, '');
}

/**
 * The part of the repository's project graph a change touches: the projects
 * containing changed files, then the projects that depend on them (directly or
 * through other projects), breadth-first up to `maxDepth` levels and
 * `maxNodes` projects. With `usages`, a dependent is kept only when its own
 * code mentions a changed type, so the graph shows the change's real reach
 * rather than every project that happens to reference a changed one. Paths are matched case-insensitively (Windows checkouts
 * reference projects with inconsistent casing).
 */
export function projectImpact(
  scanned: readonly ScannedProject[],
  changedFiles: readonly string[],
  limits: { maxDepth: number; maxNodes: number },
  usages?: ImpactUsages,
): ProjectImpact {
  const key = (path: string) => path.toLowerCase();
  const byKey = new Map(scanned.map((project) => [key(project.path), project]));
  const byFile = new Map<string, string[]>();
  for (const projectKey of byKey.keys()) {
    const file = posix.basename(projectKey);
    byFile.set(file, [...(byFile.get(file) ?? []), projectKey]);
  }
  // A suffix reference resolves only when exactly one project path ends with it.
  const resolve = (reference: string): string | null => {
    const lower = key(reference);
    if (!lower.startsWith(ANY_ROOT)) return byKey.has(lower) ? lower : null;
    const suffix = lower.slice(ANY_ROOT.length);
    const matches = (byFile.get(posix.basename(suffix)) ?? []).filter((candidate) => candidate === suffix || candidate.endsWith(`/${suffix}`));
    return matches.length === 1 ? matches[0] : null;
  };
  const referencesOf = new Map(scanned.map((project) => [key(project.path),
    [...new Set(project.references.map(resolve).filter((target): target is string => target !== null))]]));
  const dependents = new Map<string, Set<string>>();
  for (const [projectKey, targets] of referencesOf) {
    for (const target of targets) {
      const set = dependents.get(target) ?? new Set<string>();
      set.add(projectKey);
      dependents.set(target, set);
    }
  }

  // The deepest project folder containing a file owns it.
  const owners = scanned
    .map((project) => ({ key: key(project.path), dir: key(posix.dirname(project.path)) }))
    .sort((left, right) => right.dir.length - left.dir.length);
  const ownerOf = (file: string) => {
    const fileKey = key(file);
    return owners.find((candidate) => candidate.dir === '.' || fileKey.startsWith(`${candidate.dir}/`));
  };
  const changed = new Map<string, string[]>();
  const unmappedFiles: string[] = [];
  for (const file of changedFiles) {
    const owner = ownerOf(file);
    if (!owner) {
      unmappedFiles.push(file);
      continue;
    }
    changed.set(owner.key, [...(changed.get(owner.key) ?? []), file]);
  }

  const depth = new Map<string, { depth: number; via: string | null }>();
  const viaOf = new Map<string, string>();
  for (const projectKey of changed.keys()) depth.set(projectKey, { depth: 0, via: null });
  let frontier = [...changed.keys()];
  for (let level = 1; level <= limits.maxDepth && frontier.length > 0; level += 1) {
    const next: string[] = [];
    for (const projectKey of frontier) {
      for (const dependent of dependents.get(projectKey) ?? []) {
        if (depth.has(dependent)) continue;
        depth.set(dependent, { depth: level, via: projectKey });
        viaOf.set(dependent, projectKey);
        next.push(dependent);
      }
    }
    frontier = next;
  }

  // Which changed types each project's code mentions.
  const used = new Map<string, { symbols: Set<string>; files: Set<string> }>();
  for (const usage of usages?.files ?? []) {
    const owner = ownerOf(usage.path);
    if (!owner) continue;
    const entry = used.get(owner.key) ?? { symbols: new Set<string>(), files: new Set<string>() };
    entry.symbols.add(usage.symbol);
    entry.files.add(usage.path);
    used.set(owner.key, entry);
  }
  if (usages) {
    for (const [projectKey, info] of depth) {
      if (info.depth > 0 && !used.has(projectKey)) depth.delete(projectKey);
    }
    // A kept project hangs off its nearest kept ancestor on the way to the change.
    for (const info of depth.values()) {
      while (info.via && !depth.has(info.via)) info.via = viaOf.get(info.via)!;
    }
  }

  const ordered = [...depth].sort((left, right) => left[1].depth - right[1].depth
    || projectName(byKey.get(left[0])!.path).localeCompare(projectName(byKey.get(right[0])!.path)));
  // Changed projects are always shown; impacted ones fill the remaining room.
  const kept = ordered.filter(([, info], index) => info.depth === 0 || index < limits.maxNodes);
  const keptKeys = new Set(kept.map(([projectKey]) => projectKey));
  const projects = kept.map(([projectKey, info]): ImpactProject => {
    const project = byKey.get(projectKey)!;
    const name = projectName(project.path);
    return {
      id: project.path,
      name,
      role: info.depth === 0 ? 'changed' : 'impacted',
      depth: info.depth,
      via: info.via ? byKey.get(info.via)!.path : null,
      test: isTestProjectName(name),
      changedFiles: changed.get(projectKey) ?? [],
      dependents: dependents.get(projectKey)?.size ?? 0,
      uses: info.depth === 0 ? [] : [...(used.get(projectKey)?.symbols ?? [])].sort(),
      usageFiles: info.depth === 0 ? 0 : used.get(projectKey)?.files.size ?? 0,
    };
  });
  const edges: ImpactEdge[] = [];
  for (const [projectKey] of kept) {
    const project = byKey.get(projectKey)!;
    for (const reference of referencesOf.get(projectKey)!) {
      if (keptKeys.has(reference)) edges.push({ from: project.path, to: byKey.get(reference)!.path });
    }
    // Reaches the change only through projects left out: link it to the kept one it hangs off.
    const via = depth.get(projectKey)!.via;
    if (via && keptKeys.has(via) && !referencesOf.get(projectKey)!.includes(via)) {
      edges.push({ from: project.path, to: byKey.get(via)!.path });
    }
  }
  return {
    projects,
    edges,
    totalProjects: scanned.length,
    hiddenImpacted: ordered.length - kept.length,
    unmappedFiles,
    symbols: usages?.symbols ?? [],
  };
}

/** The chain of project names from a changed project to `projectId` (inclusive). */
export function impactChain(impact: ProjectImpact, projectId: string): string[] {
  const byId = new Map(impact.projects.map((project) => [project.id, project]));
  const chain: string[] = [];
  let current = byId.get(projectId);
  while (current) {
    chain.unshift(current.name);
    current = current.via ? byId.get(current.via) : undefined;
  }
  return chain;
}
