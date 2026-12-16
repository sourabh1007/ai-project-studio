import { createHash } from 'node:crypto';
import { NotFoundError } from '../kernel/error-types.js';
import type { BuiltChangeGraph } from '../pr-review/change-graph-builder.js';
import type { PreviewEntries, PreviewEntry } from '../working-changes/working-changes-contract.js';
import { buildChangeExplanationPrompt, buildImpactExplanationPrompt, parseBulletLists } from './explain-prompts.js';
import { changedSymbols, symbolLabel, type ChangedSymbol } from './change-symbols.js';
import { impactChain, projectImpact, type ImpactUsages, type ProjectImpact, type ScannedProject } from './project-graph.js';
import type {
  ChangeExplanation,
  ImpactExplanation,
  SessionChangeGraph,
  SessionCodeGraph,
  SessionGraphsDeps,
  SessionGraphsService,
} from './session-graphs-contract.js';

/** Explanations kept in memory; the oldest are dropped beyond this. */
const MAX_CACHED_EXPLANATIONS = 500;
/** Connected files named in a change explanation prompt. */
const MAX_RELATED_FILES = 8;

const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 24);
const bullets = (items: string[]) => items.map((item) => `- ${item}`).join('\n');

export function createSessionGraphsService(deps: SessionGraphsDeps): SessionGraphsService {
  const { config } = deps;
  const graphs = new Map<string, { key: string; value: Promise<BuiltChangeGraph> }>();
  const scans = new Map<string, { signature: string; at: number; value: Promise<ScannedProject[]> }>();
  const pending = new Map<string, Promise<unknown>>();
  const explained = new Map<string, ChangeExplanation>();
  const usageScans = new Map<string, { key: string; value: Promise<ImpactUsages> }>();
  const symbolSearches = new Map<string, { at: number; files: Array<{ path: string; symbol: string }> }>();
  const running = new Set<Promise<unknown>>();
  let lastUsed = deps.now();
  function watch<T>(value: Promise<T>): Promise<T> {
    running.add(value);
    void value.then(() => running.delete(value), () => running.delete(value));
    return value;
  }

  const changeKey = (preview: PreviewEntries) =>
    hash(JSON.stringify([preview.root, preview.entries.map((entry) => [entry.path, entry.status, entry.patch])]));
  const fileKey = (root: string, entry: PreviewEntry) => hash(`${root}\0${entry.path}\0${entry.status}\0${entry.patch}`);

  /** Runs `make` once per key; failures are forgotten so a retry runs again. */
  function once<T>(key: string, make: () => Promise<T>): Promise<T> {
    const existing = pending.get(key);
    if (existing) return existing as Promise<T>;
    const value = watch(make());
    pending.set(key, value);
    value.catch(() => {
      if (pending.get(key) === value) pending.delete(key);
    });
    if (pending.size > MAX_CACHED_EXPLANATIONS) pending.delete(pending.keys().next().value!);
    return value;
  }

  function graphFor(preview: PreviewEntries): Promise<BuiltChangeGraph> {
    const key = changeKey(preview);
    const cached = graphs.get(preview.root);
    if (cached?.key === key) return cached.value;
    const value = watch(deps.buildChangeGraph({
      worktreePath: preview.root,
      entries: preview.entries.map(({ path, status, patch }) => ({ path, status, patch })),
    }));
    graphs.set(preview.root, { key, value });
    value.catch(() => {
      if (graphs.get(preview.root)?.value === value) graphs.delete(preview.root);
    });
    return value;
  }

  function scanFor(root: string, listing: { signature: string; paths: string[] }): Promise<ScannedProject[]> {
    const cached = scans.get(root);
    const now = deps.now();
    if (cached && cached.signature === listing.signature && now - cached.at <= config.projectCacheMs) return cached.value;
    const value = watch(deps.scanProjects({ root, paths: listing.paths.slice(0, config.maxProjects) }));
    scans.set(root, { signature: listing.signature, at: now, value });
    value.catch(() => {
      if (scans.get(root)?.value === value) scans.delete(root);
    });
    return value;
  }

  /** Where the changed code is used; each symbol's search is reused for a while, so an edit only searches what is new. */
  function usagesFor(preview: PreviewEntries): Promise<ImpactUsages> {
    const key = changeKey(preview);
    const cached = usageScans.get(preview.root);
    if (cached?.key === key) return cached.value;
    const value = watch((async (): Promise<ImpactUsages> => {
      const code = preview.entries.filter((entry) => /\.(cs|fs|vb)$/i.test(entry.path));
      const texts = await Promise.all(code.map((entry) => (entry.status === 'deleted' ? null : deps.readText(preview.root, entry.path))));
      const symbols = changedSymbols(code.map((entry, index) => ({ path: entry.path, patch: entry.patch, text: texts[index] })), config.maxUsageSymbols);
      const now = deps.now();
      const id = (symbol: ChangedSymbol) => `${preview.root}\0${symbol.namespace}\0${symbolLabel(symbol)}`;
      const missing = symbols.filter((symbol) => {
        const hit = symbolSearches.get(id(symbol));
        return !hit || now - hit.at > config.projectCacheMs;
      });
      if (missing.length > 0) {
        const found = await deps.findUsages(preview.root, missing);
        for (const symbol of missing) {
          const label = symbolLabel(symbol);
          symbolSearches.set(id(symbol), { at: now, files: found.filter((usage) => usage.symbol === label) });
        }
        for (const [cachedId, hit] of symbolSearches) if (now - hit.at > config.projectCacheMs) symbolSearches.delete(cachedId);
      }
      return { symbols: symbols.map(symbolLabel), files: symbols.flatMap((symbol) => symbolSearches.get(id(symbol))!.files) };
    })());
    usageScans.set(preview.root, { key, value });
    value.catch(() => {
      if (usageScans.get(preview.root)?.value === value) usageScans.delete(preview.root);
    });
    return value;
  }

  async function impactFor(preview: PreviewEntries): Promise<ProjectImpact> {
    const [scanned, usages] = await Promise.all([
      deps.listProjects(preview.root).then((listing) => scanFor(preview.root, listing)),
      usagesFor(preview),
    ]);
    return projectImpact(scanned, preview.entries.map((entry) => entry.path), {
      maxDepth: config.maxImpactDepth,
      maxNodes: config.maxImpactNodes,
    }, usages);
  }

  function featureOf(sessionId: string): string {
    const featureId = deps.featureOf(sessionId);
    if (!featureId) throw new NotFoundError('This session no longer exists.');
    return featureId;
  }

  async function complete(sessionId: string, root: string, label: string, prompt: string): Promise<string> {
    const { text } = await deps.ai.runDetailed({
      featureId: featureOf(sessionId),
      originSessionId: sessionId,
      prompt,
      cwd: root,
      scope: 'internal',
      noTools: true,
      toolsOptional: true,
      label,
      timeoutMs: config.explainTimeoutMs,
    });
    return text;
  }

  return {
    releaseUnusedCaches(before) {
      if (lastUsed >= before || running.size > 0) return false;
      graphs.clear(); scans.clear(); pending.clear(); explained.clear(); usageScans.clear(); symbolSearches.clear();
      return true;
    },
    async changeGraph(sessionId) {
      lastUsed = deps.now();
      const preview = await deps.preview(sessionId);
      const graph = await graphFor(preview);
      const entries = new Map(preview.entries.map((entry) => [entry.path, entry]));
      // Blocks already explained for this exact diff show their bullets at once.
      const nodes = graph.nodes.map((node) => {
        const entry = entries.get(node.path);
        const explanation = entry && explained.get(fileKey(preview.root, entry));
        return explanation
          ? { ...node, whatItDoes: bullets(explanation.whatItDoes), whatChanged: bullets(explanation.whatChanged) }
          : node;
      });
      const result: SessionChangeGraph = { ...graph, nodes, root: preview.root, branch: preview.branch, base: preview.base };
      return result;
    },

    async explainChange(sessionId, path) {
      lastUsed = deps.now();
      featureOf(sessionId);
      const preview = await deps.preview(sessionId);
      const entry = preview.entries.find((candidate) => candidate.path === path);
      if (!entry) throw new NotFoundError(`${path} is not part of this session's change. Refresh the graph.`);
      const key = fileKey(preview.root, entry);
      return once(`change:${key}`, async (): Promise<ChangeExplanation> => {
        const graph = await graphFor(preview).catch(() => null);
        const related = [...new Set((graph?.edges ?? [])
          .filter((edge) => edge.from === path || edge.to === path)
          .map((edge) => (edge.from === path ? edge.to : edge.from)))].slice(0, MAX_RELATED_FILES);
        const text = await complete(sessionId, preview.root, `Change graph · explain ${path}`, buildChangeExplanationPrompt({
          path, status: entry.status, patch: entry.patch, related, maxChars: config.maxPromptChars,
        }));
        const parsed = parseBulletLists(text, ['whatItDoes', 'whatChanged'] as const);
        const explanation = { path, whatItDoes: parsed.whatItDoes, whatChanged: parsed.whatChanged };
        explained.set(key, explanation);
        if (explained.size > MAX_CACHED_EXPLANATIONS) explained.delete(explained.keys().next().value!);
        return explanation;
      });
    },

    async codeGraph(sessionId) {
      lastUsed = deps.now();
      const preview = await deps.preview(sessionId);
      const result: SessionCodeGraph = { ...await impactFor(preview), root: preview.root, branch: preview.branch, base: preview.base };
      return result;
    },

    async explainImpact(sessionId, projectId) {
      lastUsed = deps.now();
      featureOf(sessionId);
      const preview = await deps.preview(sessionId);
      const impact = await impactFor(preview);
      const project = impact.projects.find((candidate) => candidate.id === projectId);
      if (!project) throw new NotFoundError(`${projectId} is not in this change's Code graph. Refresh the graph.`);
      const byId = new Map(impact.projects.map((candidate) => [candidate.id, candidate]));
      let origin = project;
      while (origin.via) origin = byId.get(origin.via)!;
      const entries = new Map(preview.entries.map((entry) => [entry.path, entry]));
      const changes = origin.changedFiles.map((path) => entries.get(path)!);
      const key = hash(`${preview.root}\0${projectId}\0${changeKey(preview)}`);
      return once(`impact:${key}`, async (): Promise<ImpactExplanation> => {
        const text = await complete(sessionId, preview.root, `Code graph · impact on ${project.name}`, buildImpactExplanationPrompt({
          project: project.name,
          role: project.role,
          chain: impactChain(impact, projectId),
          dependents: project.dependents,
          test: project.test,
          uses: project.uses,
          changes,
          maxChars: config.maxPromptChars,
        }));
        const parsed = parseBulletLists(text, ['impact', 'risks', 'verify'] as const);
        return { projectId, ...parsed };
      });
    },
  };
}
