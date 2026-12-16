import type { MetaRequest, MetaRunResult } from '../meta/meta-runner.js';
import type { BuiltChangeGraph } from '../pr-review/change-graph-builder.js';
import type { PrDiffEntry } from '../pr-review/pr-review-contract.js';
import type { PreviewEntries } from '../working-changes/working-changes-contract.js';
import type { ChangedSymbol } from './change-symbols.js';
import type { SessionGraphsConfig } from './config.js';
import type { ProjectImpact, ScannedProject } from './project-graph.js';

export interface SessionGraphsDeps {
  /** The session's pull request preview as per-file patches (target branch → working tree). */
  preview(sessionId: string): Promise<PreviewEntries>;
  /** The feature a session belongs to (AI usage is attributed to it); null when unknown. */
  featureOf(sessionId: string): string | null;
  /** Static change-graph analysis, run in an isolated worker. */
  buildChangeGraph(input: { worktreePath: string; entries: PrDiffEntry[] }): Promise<BuiltChangeGraph>;
  /**
   * The repository's project files, with a signature that changes whenever any
   * of them change (so a scan can be reused until then).
   */
  listProjects(root: string): Promise<{ signature: string; paths: string[] }>;
  /** Code files that use the changed code; symbol is the symbol's label. */
  findUsages(root: string, symbols: readonly ChangedSymbol[]): Promise<Array<{ path: string; symbol: string }>>;
  /** A file's current text in the checkout; null when it is missing or unreadable. */
  readText(root: string, path: string): Promise<string | null>;
  /** Reads and parses project files, run in an isolated worker. */
  scanProjects(input: { root: string; paths: string[] }): Promise<ScannedProject[]>;
  /** One-shot, tool-less AI completion. */
  ai: { runDetailed(request: MetaRequest): Promise<MetaRunResult> };
  config: SessionGraphsConfig;
  now(): number;
}

/** The session's change as a file graph (the PR review's change graph shape). */
export interface SessionChangeGraph extends BuiltChangeGraph {
  root: string;
  branch: string | null;
  base: string | null;
}

/** The session's change as a project-level impact graph of the repository. */
export interface SessionCodeGraph extends ProjectImpact {
  root: string;
  branch: string | null;
  base: string | null;
}

export interface ChangeExplanation {
  path: string;
  whatItDoes: string[];
  whatChanged: string[];
}

export interface ImpactExplanation {
  projectId: string;
  impact: string[];
  risks: string[];
  verify: string[];
}

export interface SessionGraphsService {
  releaseUnusedCaches?(before: number): boolean;
  changeGraph(sessionId: string): Promise<SessionChangeGraph>;
  /** Concise AI bullets for one changed file (cached until its diff changes). */
  explainChange(sessionId: string, path: string): Promise<ChangeExplanation>;
  codeGraph(sessionId: string): Promise<SessionCodeGraph>;
  /** Concise AI bullets on how the change affects one project (cached until the change changes). */
  explainImpact(sessionId: string, projectId: string): Promise<ImpactExplanation>;
}
