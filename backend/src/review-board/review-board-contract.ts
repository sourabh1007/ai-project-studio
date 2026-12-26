/**
 * Contract for the generic Project Review Board.
 *
 * The board reviews *any* change from multiple engineering perspectives. Nothing
 * here is tied to a specific product, repository, service, language, config
 * system, telemetry stack or deployment model — every project-specific fact is
 * *derived from evidence* (the changed files, the PR description, the already
 * computed change graph) at runtime. See `project-discovery.ts`.
 */

/** How confident a review signal is: approved → blocked, worst-case unknown. */
export type ReviewStatus =
  | 'not-started'
  | 'needs-review'
  | 'warning'
  | 'blocked'
  | 'approved'
  | 'not-applicable';

/** Coarse risk band attached to a perspective or blast-radius dimension. */
export type ReviewRisk = 'low' | 'medium' | 'high' | 'critical' | 'unknown';

/** Severity of a single review finding. */
export type FindingSeverity = 'critical' | 'high' | 'medium' | 'low' | 'suggestion';

/** Where a perspective came from: an always-present core lens, or one that the
 * discovery engine added because the change's evidence made it relevant. */
export type PerspectiveSource = 'core' | 'detected';

/**
 * One piece of evidence backing a detection, score, risk marker or finding.
 * Every derived fact must cite at least one of these so the reviewer can see
 * *why* the board concluded what it did — and challenge it.
 */
export interface ReviewEvidence {
  /**
   * Captured-diff coordinates. Reported by the reviewer, or — marked
   * `derived` — resolved by the board from a line the evidence states or the
   * changed row matching the code it names (finding-location.ts).
   */
  location?: { path: string; line: number; side: 'RIGHT' | 'LEFT'; derived?: true };
  /** The file, document, manifest or signal the conclusion was drawn from. */
  source: string;
  /** Plain-language reason this source supports the conclusion. */
  reason: string;
  /** 0..1 confidence in this single piece of evidence. */
  confidence: number;
  /** True when read directly from the change; false when inferred/heuristic. */
  direct: boolean;
}

/** A named thing the discovery engine detected, with its supporting evidence. */
export interface DetectedItem {
  name: string;
  evidence: ReviewEvidence[];
}

/** A review lens the board will render, with why it was selected. */
export interface PerspectiveSpec {
  id: string;
  name: string;
  /** Evidence-grounded reason this perspective is on the board. */
  why: string;
  source: PerspectiveSource;
}

/**
 * The structured, evidence-derived understanding of the project the change
 * belongs to. Produced entirely from change evidence — never hardcoded.
 */
export interface ProjectModel {
  /** Derived project type label (e.g. "Backend service"); never assumed. */
  projectType: string;
  /** 0..1 confidence in the project-type classification. */
  projectTypeConfidence: number;
  /** Most-used changed languages, most frequent first. */
  primaryLanguages: string[];
  /** Remaining changed languages. */
  secondaryLanguages: string[];
  /** Names of the project/module boxes the change touched. */
  changedComponents: string[];
  /** Finer-grained module labels the change touched. */
  changedModules: string[];
  /** Top-level runtime areas (first path segment) the change touched. */
  changedRuntimePaths: string[];
  /** Configuration systems detected among the changed files. */
  configurationSystems: DetectedItem[];
  /** Test signals detected among the changed files. */
  testSignals: DetectedItem[];
  /** Derived deployment model label, or '' when none was detected. */
  deploymentModel: string;
  /** Public/internal contract artifacts detected among the changed files. */
  contracts: DetectedItem[];
  /** Blast-radius dimensions the change plausibly reaches. */
  blastRadiusDimensions: string[];
  /** The dynamic set of perspectives selected for this change. */
  perspectives: PerspectiveSpec[];
  /** 0..1 overall confidence in the derived model. */
  confidence: number;
  /** Every piece of evidence gathered while building the model. */
  evidence: ReviewEvidence[];
}

/** One concrete, evidence-backed observation under a perspective. */
export interface ReviewFinding {
  requirementIds?: string[];
  skillIds?: string[];
  id: string;
  perspectiveId: string;
  title: string;
  detail: string;
  severity: FindingSeverity;
  status: ReviewStatus;
  evidence: ReviewEvidence[];
}

/** A rendered review lens with its rolled-up status, risk and findings. */
export interface ReviewPerspective {
  id: string;
  name: string;
  why: string;
  source: PerspectiveSource;
  status: ReviewStatus;
  risk: ReviewRisk;
  findings: ReviewFinding[];
}

/** Roll-up counts shown in the board header. */
export interface ReviewBoardSummary {
  open: number;
  blocking: number;
  warnings: number;
  suggestions: number;
}

/** The board-level merge recommendation; never auto-approves. */
export type ReviewRecommendation =
  | 'approve'
  | 'request-changes'
  | 'needs-review';

/** Minimal pull identity echoed onto the board. */
export interface ReviewBoardPull {
  number: number;
  title: string;
  url: string;
  /** Commit SHA under review, so the board can confirm it reflects the latest. */
  headSha: string | null;
  /** PR author's display name or login, when known. */
  author?: string | null;
  /** PR author's avatar image URL, when known. */
  authorAvatarUrl?: string | null;
}

/**
 * The complete Project Review Board for one change, assembled from the change's
 * existing PR review (diff + change graph) and the derived project model.
 */
export interface ReviewBoard {
  contextDiscovery?: import('./review-run-contract.js').ReviewContextDiscovery;
  businessMatrix?: import('./review-run-contract.js').ReviewRequirementRow[];
  findingHistory?: import('./review-run-contract.js').ReviewFindingEvent[];
  possibleDuplicates?: Array<{ groupIds: string[]; reason: string }>;
  availablePerspectives?: PerspectiveSpec[];
  problem?: string;
  solution?: string;
  run?: import('./review-run-contract.js').ReviewRun;
  uniqueFindings?: import('./review-run-contract.js').ReviewFindingGroup[];
  /** Persisted validated results for this exact reviewed graph/head. */
  analyses?: Record<string, PerspectiveAnalysis>;
  featureId: string;
  repoId: string;
  pull: ReviewBoardPull;
  worktreePath: string;
  baseBranch: string | null;
  changedFiles: number;
  model: ProjectModel;
  perspectives: ReviewPerspective[];
  recommendation: ReviewRecommendation;
  summary: ReviewBoardSummary;
  /** Source PR review revision the board was derived from. */
  reviewUpdatedAt: string;
  /** When this board snapshot was assembled. */
  generatedAt: string;
}

/** A changed node the discovery engine reasons over (subset of the change graph). */
export interface DiscoveryNode {
  path: string;
  category: 'code' | 'test';
  kind: 'changed' | 'boundary';
  module: string | null;
}

/** A project/module box the change touched (subset of the change graph). */
export interface DiscoveryProject {
  id: string;
  name: string;
  path: string | null;
}

/** Everything the pure discovery engine needs — all drawn from the PR review. */
export interface DiscoveryInput {
  description: string | null;
  changedFiles: number;
  projects: DiscoveryProject[];
  nodes: DiscoveryNode[];
}

/** One turn in the review-agent conversation. */
export interface ReviewBoardChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * The live, analysed state of the focused perspective as the reviewer currently
 * sees it on screen. The board is re-derived on demand server-side and only
 * carries deterministic findings, so the client hands the agent the analysed
 * findings (with their file/evidence sources) and the rolled-up status/risk it
 * is looking at — otherwise the agent has no idea which code a question refers
 * to. Absent for board-wide chats or when no analysis has run yet.
 */
export interface ReviewBoardChatContext {
  status: ReviewStatus;
  risk: ReviewRisk;
  findings: ReviewFinding[];
}

/** The agent's answer to a chat turn. */
export interface ReviewBoardChatReply {
  answer: string;
  /**
   * A rating change the agent was convinced to make for the focused
   * perspective, or null when the discussion did not (yet) justify one. The
   * agent only emits this after the user supplies concrete, code-referenced
   * evidence that the current rating is wrong — never on assertion alone.
   */
  ratingChange: ReviewBoardRatingChange | null;
}

/**
 * A rating adjustment the review agent proposes for a perspective after being
 * convinced by the discussion. It carries the new verdict together with the
 * refreshed evidence-backed narrative and an explicit justification of what
 * changed the agent's mind, so the adjustment is auditable — never opaque.
 */
export interface ReviewBoardRatingChange {
  perspectiveId: string;
  /** The new rolled-up status for the perspective. */
  status: ReviewStatus;
  /** The new risk band for the perspective. */
  risk: ReviewRisk;
  /** The refreshed "what was checked" statement reflecting the discussion. */
  summary: string;
  /** The refreshed evidence-backed narrative justifying the new rating. */
  rationale: RationalePoint[];
  /** Why the agent was convinced to change the rating — the deciding evidence. */
  justification: string;
}

/** Outcome of one concrete inspection the reviewer performed for a lens. */
export type CheckStatus = 'pass' | 'concern' | 'na';

/**
 * A single line-item in the reviewer's audit trail: the specific thing that was
 * inspected, what was observed, and the outcome. Lets the UI show a line-by-line
 * account of what was actually analysed instead of a generic verdict.
 */
export interface PerspectiveCheck {
  /** The concrete file/symbol or aspect that was inspected. */
  item: string;
  /** What the reviewer observed when inspecting it. */
  finding: string;
  /** The outcome of the inspection. */
  status: CheckStatus;
}

/**
 * A single labeled step in the reviewer's verdict rationale. Together the
 * points form an evidence-backed narrative that justifies the rating — e.g.
 * "Problem" → "Solution implemented" → "Why they align" → "Verdict" for a
 * problem/solution lens, with labels natural to each lens.
 */
export interface RationalePoint {
  /** Short label for this step (e.g. "Problem", "Solution implemented"). */
  label: string;
  /** The concrete, code-referenced explanation for this step. */
  detail: string;
}

/** The AI's per-perspective verdict: findings, or an explicit skip + reason. */
export interface PerspectiveAnalysis {
  requirements?: Array<Omit<import('./review-run-contract.js').ReviewRequirementRow, 'requirement'> & { requirementId: string }>;
  assessment?: 'concerns' | 'no-concerns' | 'insufficient-evidence' | 'not-applicable';
  attemptId?: string;
  runId?: string;
  /** Warm metasession or a one-off cold CLI process, when the runner reported it. */
  transport?: ReviewTransport;
  requestedModel?: string;
  resolvedModel?: string | null;
  perspectiveId: string;
  /** The fully rolled-up perspective (deterministic + AI findings merged). */
  perspective: ReviewPerspective;
  /** True when the AI judged this perspective not applicable to the change. */
  skipped: boolean;
  /** Plain-language reason the perspective was skipped, or null. */
  skipReason: string | null;
  /**
   * A specific statement of exactly what the reviewer checked to justify this
   * lens's rating — the concrete files/symbols inspected and what was verified.
   * Present whether or not findings were raised; null when the model omitted it.
   */
  summary: string | null;
  /**
   * An evidence-backed, labeled narrative justifying the rating (problem,
   * solution implemented, why they align, verdict — or labels natural to the
   * lens). Empty when the model supplied none.
   */
  rationale: RationalePoint[];
  /**
   * A line-by-line audit trail of what the reviewer actually inspected and the
   * outcome of each inspection. Empty when the model supplied none.
   */
  checks: PerspectiveCheck[];
}

/**
 * A single live activity line produced while a perspective is being analysed.
 * Streamed over the workspace event bus so the UI can show, in real time, what
 * the AI reviewer is actually doing for a given perspective. `sessionId` lets
 * the client detect a fresh run/attempt (a new metasession) and reset the
 * accumulated activity for that perspective.
 */
export interface ReviewBoardActivity {
  featureId: string;
  perspectiveId: string;
  /** The metasession the line came from; changes on each new run/attempt. */
  sessionId: string;
  /** One concise, human-readable line of what the reviewer is doing. */
  line: string;
}

/** Events the review board publishes onto the workspace bus. */
export type ReviewBoardEventMap = {
  'review.board.activity': ReviewBoardActivity;
};

/**
 * One streamed event from a whole-board analysis pass ({@link
 * ReviewBoardService.analyzeAll}). The server fans the perspectives out across
 * the warm metasession pool and emits one `analyzing` when a lens starts, then
 * exactly one terminal `analyzed`/`failed` when it settles. Streaming these as
 * they complete lets the UI drive the entire parallel pass over a *single*
 * long-lived request instead of one browser socket per perspective — so the
 * real limiter becomes the pool, not the browser's per-origin connection cap.
 */
export type ReviewBoardPerspectiveEvent =
  | { type: 'analyzing'; perspectiveId: string; transport?: ReviewTransport }
  | { type: 'analyzed'; analysis: PerspectiveAnalysis }
  | { type: 'failed'; perspectiveId: string; error: string; failureClass?: ReviewFailureClass }
  /** A transient failure is being retried automatically before the lens is reported incomplete. */
  | { type: 'retrying'; perspectiveId: string; attempt: number; error: string; failureClass: ReviewFailureClass; transport?: ReviewTransport }
  | { type: 'phase'; phase: 'preparing' | 'reviewing' }
  | ({ type: 'capacity' } & ReviewCapacityState)
  /** Written by the stream route while the socket is idle so clients can detect a dead connection. */
  | { type: 'heartbeat'; at: string }
  /** The run ended; `status` is the persisted run status (absent for legacy runs without a manifest). */
  | { type: 'done'; status?: import('./review-run-contract.js').ReviewRun['status'] };

/**
 * Why a perspective could not be analysed. `connection` is reserved for the
 * client (a lost stream); the backend reports the other four.
 */
export type ReviewFailureClass = 'connection' | 'capacity' | 'timeout' | 'provider' | 'ai';

/** Which metasession transport produced (or is producing) a perspective. */
export type ReviewTransport = 'warm' | 'cold';

/** Warm-metasession availability a run reports while it waits to dispatch lenses. */
export interface ReviewCapacityState {
  state: 'waiting' | 'ready' | 'cold-fallback' | 'unavailable';
  /** Booted agent-lane sessions (idle or busy). */
  ready: number;
  /** Agent-lane sessions still starting. */
  starting: number;
  /** Sessions the agent lane is sized for. */
  target: number;
  /** Why sessions are not ready (capacity limit, recovery, startup), when known. */
  reason?: string;
  waitedMs: number;
}

/** Live warm-capacity reading and pool reservation used by review runs. */
export interface ReviewCapacityPort {
  status(): { ready: number; starting: number; target: number; reason?: string; unavailable?: string };
  /**
   * Ask the agent lane for at least `width` sessions and keep idle retirement
   * from shrinking it below that until the returned release runs or `untilMs`
   * (epoch ms) passes.
   */
  reserve(width: number, untilMs: number): () => void;
}

/** Sink the server-side fan-out writes each per-perspective event to. */
export interface ReviewBoardStreamSink {
  emit(event: ReviewBoardPerspectiveEvent): void;
}

/** Application service backing the Project Review Board page. */
export interface ReviewBoardService {
  loadContext?(featureId: string, signal?: AbortSignal): Promise<ReviewBoard>;
  repositorySkills?(featureId: string, signal?: AbortSignal): Promise<import('./review-run-contract.js').ReviewRepositorySkills>;
  manageFindings?(featureId: string, action: import('./review-run-contract.js').ReviewFindingAction): ReviewBoard;
  discussion?(featureId: string): Promise<import('./review-run-contract.js').ReviewDiscussionResult>;
  configure?(featureId: string, options: import('./review-run-contract.js').ReviewOptions, signal?: AbortSignal): Promise<ReviewBoard>;
  cancel?(featureId: string): void;
  /** The board for a review feature, or throws when no review exists. */
  get(featureId: string): ReviewBoard;
  /**
   * Run the AI reviewer over the change and return the board enriched with
   * evidence-backed, per-perspective findings merged on top of the
   * deterministic ones. Throws when no PR review exists.
   */
  analyze(featureId: string, signal?: AbortSignal): Promise<ReviewBoard>;
  /**
   * Run the AI reviewer over a *single* perspective and return its rolled-up
   * result. Lets the UI analyse perspectives independently and show live,
   * per-perspective progress. Throws when no PR review exists or the
   * perspective id is not on the board.
   */
  analyzePerspective(
    featureId: string,
    perspectiveId: string,
    signal?: AbortSignal,
  ): Promise<PerspectiveAnalysis>;
  /**
   * Run the AI reviewer over *every* perspective, fanning them out across the
   * warm metasession pool (reserving one session for other IDE work) and
   * streaming each lens' result to `sink` as it settles. Runs entirely
   * server-side so the whole parallel pass is driven over one request rather
   * than one browser connection per perspective. Resolves when every
   * perspective has settled (or the request is aborted). Throws only when no PR
   * review exists; individual perspective failures are streamed as `failed`
   * events, not thrown.
   */
  analyzeAll(
    featureId: string,
    sink: ReviewBoardStreamSink,
    signal?: AbortSignal,
  ): Promise<void>;
  /**
   * Reattach to the feature's active run without starting work: replays the
   * latest per-perspective state, then tails live events until the run ends or
   * `signal` aborts. Returns false (emitting nothing) when no run is active.
   */
  attach?(featureId: string, sink: ReviewBoardStreamSink, signal?: AbortSignal): Promise<boolean>;
  /**
   * Resume an `interrupted` run in the background, re-running only perspectives
   * without a saved analysis. Refuses (and records why) when the PR head or
   * pinned target changed since the run was prepared.
   */
  resume?(featureId: string): Promise<'resumed' | 'blocked' | 'skipped'>;
  /**
   * Ask the context-aware review agent a question. `perspectiveId` scopes the
   * conversation to one lens (or is null for the whole board). `context` carries
   * the analysed findings/rating the reviewer currently sees, so the agent can
   * reason about concrete code; it is optional for board-wide or unanalysed
   * chats. Throws when no PR review exists.
   */
  chat(
    featureId: string,
    perspectiveId: string | null,
    messages: ReviewBoardChatMessage[],
    context?: ReviewBoardChatContext | null,
    signal?: AbortSignal,
  ): Promise<ReviewBoardChatReply>;
}
