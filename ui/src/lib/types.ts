/** Shared DTO types mirroring the backend API contracts. */
export interface PlannerWorkEvidence {
  id: string;
  kind: 'prompt' | 'response' | 'agent' | 'skill' | 'pr' | 'meeting';
  label: string;
  text: string;
  at: string;
  sessionId: string | null;
  completed: boolean;
  truncated?: boolean;
}
export interface PlannerWorkProvenance {
  featureId: string;
  updatedAt: string;
  completion: 'requested-or-ongoing' | 'reported-complete';
  evidence: PlannerWorkEvidence[];
}
export interface PlannerTrackingJob {
  featureId: string;
  workspaceName: string;
  repositoryName: string | null;
  queuedAt: string;
  startedAt: string | null;
  phase: 'queued' | 'reading' | 'analyzing' | 'retry-wait';
  retryAt: string | null;
  evidenceCount: number | null;
  sessionCount: number | null;
}
export interface PlannerTrackingResult {
  job: PlannerTrackingJob;
  finishedAt: string;
  outcome: 'updated' | 'unchanged' | 'no-evidence' | 'unavailable' | 'retry-wait' | 'failed' | 'cancelled';
  taskCount: number | null;
}
export interface PlannerTrackingStatus {
  enabled: boolean;
  running: boolean;
  queued: number;
  lastUpdatedAt: string | null;
  error: string | null;
  jobs?: PlannerTrackingJob[];
  currentJob?: PlannerTrackingJob | null;
  lastRun?: PlannerTrackingResult | null;
  pollIntervalMs?: number;
}

export type MeetingConfidence = 'measured' | 'estimated';
export type MeetingEvidenceSource = 'attendance-report' | 'transcript' | 'ai-insights' | 'workiq' | 'calendar' | 'transcript-summary';
export interface MeetingMeasure { value: number; confidence: MeetingConfidence; source: MeetingEvidenceSource; note?: string }
export interface MeetingHighlight { items: string[]; source: MeetingEvidenceSource | null }
export interface MeetingView {
  id: string;
  subject: string;
  start: string;
  end: string;
  day: string;
  scheduledMinutes: number;
  isOrganizer: boolean;
  organizerName: string | null;
  attendance: 'attended' | 'not-attended' | 'unknown';
  attendanceSource: MeetingEvidenceSource | null;
  attendanceConfidence: MeetingConfidence | null;
  attendedMinutes: MeetingMeasure | null;
  talkSeconds: MeetingMeasure | null;
  talkShare: MeetingMeasure | null;
  turns: MeetingMeasure | null;
  speakers: number | null;
  meetingSpeechSeconds: number | null;
  speakerIdentified: boolean | null;
  /** Attendance, transcript and insights have not been checked yet. */
  detailsPending: boolean;
  topics: MeetingHighlight;
  contributions: MeetingHighlight;
  actionItems: MeetingHighlight;
  evidence: MeetingEvidenceSource[];
  task: { id: string; date: string } | null;
}
export type MeetingGranularity = 'day' | 'week' | 'month';
export interface MeetingSplit { measured: number; estimated: number }
export interface MeetingBucket {
  key: string;
  label: string;
  start: string;
  end: string;
  meetings: number;
  attendedMinutes: MeetingSplit;
  talkSeconds: MeetingSplit;
}
export interface MeetingStats {
  from: string;
  to: string;
  granularity: MeetingGranularity;
  totals: {
    meetingsAttended: number;
    meetingsUnknown: number;
    meetingsOrganized: number;
    attendedMinutes: MeetingSplit;
    talkSeconds: MeetingSplit;
    talkMeetings: MeetingSplit;
    talkShare: number | null;
    talkShareMeetings: number;
  };
  buckets: MeetingBucket[];
  topics: { topic: string; meetings: number }[];
}
export interface MeetingsStatus {
  enabled: boolean;
  available: boolean;
  unavailableReason: string | null;
  running: boolean;
  phase: 'idle' | 'identity' | 'listing' | 'probing' | 'asking' | 'summarizing' | 'tasks';
  syncRequested: boolean;
  lastSyncAt: string | null;
  nextSyncAt: string | null;
  retryAt: string | null;
  lastError: string | null;
  importing: boolean;
  progress: { meetings: number; attended: number; probesPending: number; daysPending: number; summariesPending: number };
  lookbackDays: number;
  workiqEnabled: boolean;
  summaryEnabled: boolean;
}

/** Whether the bundled Microsoft `agency` CLI is installed on this machine. */
export interface AgencyStatus {
  installed: boolean;
  /** Background auto-upgrade state, populated once the IDE starts a refresh. */
  upgrade?: AgencyUpgradeState;
}

/** Lifecycle of the IDE's background "keep agency current" upgrade. */
export type AgencyUpgradePhase = 'idle' | 'upgrading' | 'done' | 'error';

/** Current auto-upgrade phase reported by the backend. */
export interface AgencyUpgradeState {
  phase: AgencyUpgradePhase;
  message?: string;
  /** True when the last successful upgrade applied a different version. */
  updated?: boolean;
  /** Agency version after the upgrade, when the backend could read one. */
  version?: string | null;
  /** Agency version before the upgrade, when the backend could read one. */
  previousVersion?: string | null;
}

/** Install state + default selection for the first-run provider gate. */
export interface ProviderAutomationReadiness {
  supported: boolean;
  reason: string | null;
  integrationSupported?: boolean;
  state?: 'checking' | 'ready' | 'blocked' | 'unsupported';
}

export interface ProviderFeature {
  id: string;
  label: string;
  status: 'available' | 'setup-required' | 'checking' | 'integration-required' | 'unsupported';
  reason: string | null;
}

export interface ProviderBootstrapInfo {
  /** Provider id chosen as the default for new sessions (network-based). */
  defaultProvider: string;
  /** Each registered provider with whether its CLI is installed. */
  providers: Array<{ id: string; installed: boolean }>;
  /**
   * True when signed in with a Microsoft identity (Azure DevOps). Agency — an
   * internal Microsoft tool — is exposed only when this is true; when false the
   * UI hides every trace of Agency. Absent on older backends (treated as
   * "unknown", i.e. shown).
   */
  microsoftSignedIn?: boolean;
}

/** Lightweight backend liveness probe payload (`GET /health`). */
export interface HealthStatus {
  status: 'ok';
  uptimeMs: number;
  resources?: ResourceSnapshot;
}

/** Health of a single backend subsystem or an AI provider. */
export type HealthState = 'ok' | 'degraded' | 'down';

/** A subsystem probe result in the system-health report (`GET /system-health`). */
export interface HealthCheckResult {
  id: string;
  title: string;
  state: HealthState;
  /** Short human-readable context, when the probe provides one. */
  detail?: string;
  /** Wall-clock time the probe took, in milliseconds. */
  latencyMs: number;
}

/** Install/upgrade health of one AI provider in the system-health report. */
export interface ProviderHealth {
  id: string;
  title: string;
  installed: boolean;
  version?: string;
  upgradePhase?: string;
  detail?: string;
}

/** Aggregated backend + provider health (`GET /system-health`). */
export interface SystemHealthReport {
  generatedAt: string;
  /** Worst state across the subsystem checks (providers are informational). */
  overall: HealthState;
  checks: HealthCheckResult[];
  providers: ProviderHealth[];
}

export interface ResourceSnapshot {
  status: 'normal' | 'pressure' | 'unknown';
  reasons: ('high-cpu' | 'low-memory' | 'event-loop-lag')[];
  measuredAt: number | null;
  staleAfterMs: number;
  cpuPercent: number | null;
  freeMemoryBytes: number | null;
  totalMemoryBytes: number | null;
  eventLoopDelayMs: number | null;
  backgroundWork?: {
    active: number;
    queued: number;
    maxWorkers: number;
    maxQueued: number;
  };
}

export interface GithubStatus {
  authenticated: boolean;
  login: string | null;
}

export interface GithubAccount {
  login: string;
  active: boolean;
}

export interface AzureDevOpsStatus {
  authenticated: boolean;
  account: string | null;
  /** Why a sign-in did not complete (surfaced to the user); null otherwise. */
  message?: string | null;
}

/** The one-time device code shown to the user during GitHub device-flow sign-in. */
export interface DeviceCodeStart {
  userCode: string;
  verificationUri: string;
  deviceCode: string;
  interval: number;
  expiresIn: number;
}

/** Result of a single device-flow poll. */
export type DevicePollResult =
  | { status: 'pending'; slowDown?: boolean }
  | { status: 'success' }
  | { status: 'error'; message: string };

/** The source-control provider a repository was selected from. */
export type RepoProvider = 'github' | 'azure-devops';

/**
 * A repository the user has chosen to work on — the top-level unit of the
 * workspace. Features belong to a repository and every session runs inside the
 * repository's local checkout.
 */
export interface Repository {
  id: string;
  provider: RepoProvider;
  remoteUrl: string;
  name: string;
  localPath: string;
  defaultBranch: string | null;
  createdAt: string;
}

export type RepositoryContextStatus =
  | 'pending'
  | 'generating'
  | 'ready'
  | 'stale'
  | 'failed';

export type RepositoryContextStepStatus =
  | 'pending'
  | 'running'
  | 'ok'
  | 'failed'
  | 'skipped';

export interface RepositoryContextStep {
  key: string;
  label: string;
  status: RepositoryContextStepStatus;
  detail: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface RepositoryContextFailure {
  code: string;
  message: string;
  failedAt: string;
  retryable: boolean;
  step: string | null;
}

export interface RepositoryContext {
  repositoryId: string;
  status: RepositoryContextStatus;
  content: string | null;
  sourceRevision: string | null;
  timestamps: {
    createdAt: string;
    updatedAt: string;
    generationStartedAt: string | null;
    generatedAt: string | null;
  };
  steps: RepositoryContextStep[];
  failure: RepositoryContextFailure | null;
}

/** Whether a single agent-readiness parameter is satisfied by the repository. */
export type ReadinessStatus = 'pass' | 'fail';

/** A repo-native skill or custom-agent definition discovered on the branch. */
export interface RepoDefinitionEntry {
  name: string;
  description: string;
  author: string;
  path: string;
}

/** One evaluated agent-readiness parameter and how the repository measured up. */
export interface ReadinessCheck {
  key: string;
  label: string;
  requirement: string;
  status: ReadinessStatus;
  detail: string | null;
}

/** Aggregated, on-demand insights for a repository's default branch. */
export interface RepoInsights {
  repositoryId: string;
  branch: string;
  agents: RepoDefinitionEntry[];
  skills: RepoDefinitionEntry[];
  /** Documentation / troubleshooting-guide files discovered on the branch. */
  docs: RepoDefinitionEntry[];
  readiness: ReadinessCheck[];
  /** True when every readiness parameter passes. */
  agentReady: boolean;
  generatedAt: string;
}

/** The full, read-only content of a discovered skill/agent/doc file. */
export interface RepoDefinitionContent {
  path: string;
  branch: string;
  content: string;
}

/** The four independently-analysed sections of a repository insights scan. */
export type RepoInsightsSection = 'agents' | 'skills' | 'docs' | 'readiness';

/**
 * One event from a streaming insights analysis. The server resolves the branch,
 * fans the four sections out across the warm metasession pool, and emits per
 * section a `section-analyzing` (again with `healing: true` while it self-heals)
 * then a terminal `section` or `section-failed`, closing with a `done`.
 */
export type RepoInsightsStreamEvent =
  | { type: 'restored'; insights: RepoInsights }
  | { type: 'branch'; branch: string }
  | { type: 'section-analyzing'; section: RepoInsightsSection; healing: boolean }
  | {
      type: 'section';
      section: RepoInsightsSection;
      entries?: RepoDefinitionEntry[];
      readiness?: ReadinessCheck[];
      analysis: string | null;
      analysisError?: string;
    }
  | { type: 'section-failed'; section: RepoInsightsSection; error: string }
  | { type: 'done'; insights: RepoInsights };

/** Lifecycle of a single analysis step within a PR review. */
export type PrReviewStepStatus = 'pending' | 'generating' | 'ready' | 'failed';

/** A retryable generation failure surfaced for one step. */
export interface PrReviewFailure {
  message: string;
  failedAt: string;
}

/**
 * Usage attributed to the metasession that produced one analysis step, so the
 * review page can highlight the exact tokens and credits each metasession spent.
 */
export interface MetaUsage {
  sessionId: string;
  inputTokens: number | null;
  outputTokens: number | null;
  nanoAiu: number | null;
  credits: number | null;
}

/** Fields shared by every AI analysis step. */
export interface PrReviewStepBase {
  status: PrReviewStepStatus;
  metaSessionId: string | null;
  usage: MetaUsage | null;
  failure: PrReviewFailure | null;
  /** Live, human-readable activity lines streamed from this step's metasession. */
  activity: string[];
  generatedAt: string | null;
}

/** The problem statement distilled from the PR description by a metasession. */
export interface ProblemStatementStep extends PrReviewStepBase {
  content: string | null;
  /** False when the description carried too little to derive a problem. */
  sufficient: boolean;
}

/**
 * A project the PR's changed files belong to — the square box files are grouped
 * into. Resolved deterministically by walking up to the nearest project manifest
 * (C#: the closest `.csproj`); files with no manifest share a "No project" box.
 */
export interface ChangeGraphProject {
  /** Stable id (the manifest's repo-relative path, or `__none__`). */
  id: string;
  /** Human-readable name shown on the box (manifest file name, sans extension). */
  name: string;
  /** Repo-relative path of the manifest file, or null for the synthetic box. */
  path: string | null;
}

/** How a file was changed by the PR. Drives node colour coding. */
export type PrChangeKind = 'added' | 'modified' | 'deleted' | 'renamed';

/** Whether a changed file is production code or a test. */
export type ChangeGraphCategory = 'code' | 'test';

/** Whether a node is a changed file (orange) or a boundary caller (blue). */
export type ChangeGraphNodeKind = 'changed' | 'boundary';

/**
 * One file in the reference graph. A node is either a file the PR changed
 * (`kind: 'changed'`, orange) or the nearest unchanged caller of a changed file
 * (`kind: 'boundary'`, blue — "who is calling the change").
 */
export interface ChangeGraphNode {
  /** Repository-relative path (the node label and stable id). */
  path: string;
  /** The `id` of the project box this file belongs to. */
  projectId: string;
  /** Finer-grained grouping label (C#: namespace); null when unknown. */
  module: string | null;
  /** Production code vs test — selects which graph the file appears in. */
  category: ChangeGraphCategory;
  /** Whether this is a changed file (orange) or a boundary caller (blue). */
  kind: ChangeGraphNodeKind;
  /** How the PR changed this file; null for boundary callers (unchanged). */
  changeKind: PrChangeKind | null;
  /** The per-file unified diff; empty for boundary callers. */
  diff: string;
  /** What this file does in the codebase, independent of this PR; lazy on click. */
  whatItDoes: string;
  /** What this PR changes in this file; lazy on click. Empty for boundary callers. */
  whatChanged: string;
  /**
   * Syntactic review findings for the change; lazy on click. Each entry is one
   * finding. Empty means no issues were found (or a boundary caller).
   */
  review: string[];
  /**
   * For test files, a per-test-method explanation of what the PR changed in each
   * touched test; lazy on click. Absent/empty for code files, boundary callers,
   * and legacy payloads produced before per-method explanations existed.
   */
  testMethods?: TestMethodExplanation[];
}

/** A plain-English explanation of what a PR changed in one test method. */
export interface TestMethodExplanation {
  /** The test/method name (matches a segment name from the file's diff). */
  name: string;
  /** What this PR changed in that specific test method. */
  whatChanged: string;
}

/**
 * One concrete reference an edge represents: the type in the `to` file that is
 * used, and the calling function/member in the `from` file where it appears.
 */
export interface ChangeGraphEdgeCall {
  symbol: string;
  caller: string | null;
}

/**
 * A directed reference edge `from → to`: the `from` file statically references a
 * type declared by the `to` file. Either both endpoints are changed files, or
 * `from` is a boundary caller of the changed file `to`. Same category.
 */
export interface ChangeGraphEdge {
  /** Repo-relative path of the referencing file. */
  from: string;
  /** Repo-relative path of the declaring file. */
  to: string;
  /** The concrete calls this edge aggregates; absent only on legacy payloads. */
  calls?: ChangeGraphEdgeCall[];
}

/**
 * The change-graph step: a deterministic reference graph of the PR's changed
 * files. Nodes are changed files grouped into project boxes; edges are static
 * type references between changed files. Built with no AI.
 */
export interface ChangeGraphStep extends PrReviewStepBase {
  projects: ChangeGraphProject[];
  nodes: ChangeGraphNode[];
  edges: ChangeGraphEdge[];
}

/** The two analysis steps that make up a review, in execution order. */
export type PrReviewStepKey = 'problemStatement' | 'changeGraph';

/** One turn in the change-graph "explain this diagram" support chat. */
export interface PrReviewChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** The assistant's answer to a change-graph chat turn. */
export interface PrReviewChatReply {
  answer: string;
  /** Optional diagram overlay parsed from the answer; absent when none. */
  annotations?: ChangeGraphAnnotations;
}

/** A short note the chat pins to one node to enrich the diagram. */
export interface ChangeGraphAnnotationNote {
  path: string;
  text: string;
}

/**
 * The full current worktree content of one reviewed file, so the reviewer can
 * open the whole file with the PR's changes highlighted and comment on any line.
 * `content` is null when the file can't be read (deleted or binary).
 */
export interface PrReviewFileContent {
  path: string;
  content: string | null;
}

/** An overlay the "explain this diagram" chat attaches to enhance the diagram. */
export interface ChangeGraphAnnotations {
  /** Node paths to spotlight. */
  highlight: string[];
  /** An ordered path of node paths to trace as a flow. */
  focusFlow: string[];
  /** Short notes pinned to specific nodes. */
  notes: ChangeGraphAnnotationNote[];
}

/** Minimal pull-request identity captured with a review. */
export interface PrReviewPull {
  number: number;
  title: string;
  url: string;
  sourceBranch?: string;
  author?: string | null;
  /** Author's avatar image URL; null/absent when unknown. */
  authorAvatarUrl?: string | null;
  /** Commit SHA under review (present on the board's pull); null until known. */
  headSha?: string | null;
}

/** A multi-step AI review of a pull request, keyed by its review feature. */
export interface PrReview {
  analysisDeferred?: boolean;
  featureId: string;
  repoId: string;
  pull: PrReviewPull;
  worktreePath: string;
  /** Commit SHA currently checked out for review; null until the server knows it. */
  headSha: string | null;
  baseBranch: string | null;
  /** The raw PR description as fetched, before AI distillation; null when none. */
  description: string | null;
  problemStatement: ProblemStatementStep;
  changeGraph: ChangeGraphStep;
  changedFiles: number | null;
  timestamps: {
    createdAt: string;
    updatedAt: string;
  };
}

/** Whether a PR review thread is open (`active`) or resolved. */
export type PrCommentThreadStatus = 'active' | 'resolved';

/* ── Project Review Board ───────────────────────────────────────────────── */

/** How confident a review signal is. Mirrors the backend contract. */
export type ReviewStatus =
  | 'not-started'
  | 'needs-review'
  | 'warning'
  | 'blocked'
  | 'approved'
  | 'not-applicable';

/** Coarse risk band for a perspective or blast-radius dimension. */
export type ReviewRisk = 'low' | 'medium' | 'high' | 'critical' | 'unknown';

/** Severity of a single review finding. */
export type FindingSeverity =
  | 'critical'
  | 'high'
  | 'medium'
  | 'low'
  | 'suggestion';

/** Whether a perspective is an always-present core lens or an evidence-derived one. */
export type PerspectiveSource = 'core' | 'detected';

export interface PerspectiveSpec {
  id: string;
  name: string;
  why: string;
  source: PerspectiveSource;
}

/** One piece of evidence backing a detection, risk marker or finding. */
export interface ReviewEvidence {
  source: string;
  reason: string;
  confidence: number;
  direct: boolean;
  /** derived: matched by the board from the cited code, not reported by the reviewer. */
  location?: { path: string; line: number; side: 'RIGHT' | 'LEFT'; derived?: true };
}

/** A named thing the discovery engine detected, with its evidence. */
export interface DetectedItem {
  name: string;
  evidence: ReviewEvidence[];
}

/** The evidence-derived understanding of the project a change belongs to. */
export interface ProjectModel {
  perspectives?: PerspectiveSpec[];
  projectType: string;
  projectTypeConfidence: number;
  primaryLanguages: string[];
  secondaryLanguages: string[];
  changedComponents: string[];
  changedModules: string[];
  changedRuntimePaths: string[];
  configurationSystems: DetectedItem[];
  testSignals: DetectedItem[];
  deploymentModel: string;
  contracts: DetectedItem[];
  blastRadiusDimensions: string[];
  confidence: number;
  evidence: ReviewEvidence[];
}

/** One concrete, evidence-backed observation under a perspective. */
export interface ReviewFinding {
  id: string;
  perspectiveId: string;
  title: string;
  detail: string;
  severity: FindingSeverity;
  status: ReviewStatus;
  evidence: ReviewEvidence[];
  skillIds?: string[];
  requirementIds?: string[];
}

export interface ReviewRequirement {
  id: string;
  text: string;
  source: string;
  fingerprint: string;
  priority: number;
}

export interface ReviewRequirementRow {
  requirement: ReviewRequirement;
  assessment: 'supported' | 'violated' | 'not-assessed' | 'ambiguous';
  explanation: string;
  evidence: ReviewEvidence[];
  findingIds: string[];
}

export type ReviewFindingDisposition = 'open' | 'dismissed' | 'fix-verified';
export type ReviewFindingAction = 'merge' | 'split' | 'disposition' | 'severity' | 'undo';

export interface ReviewFindingEvent {
  id: string;
  action: ReviewFindingAction;
  observationIds: string[];
  reason: string;
  at: string;
  disposition?: ReviewFindingDisposition;
  severity?: FindingSeverity;
  targetEventId?: string;
}

export interface ReviewFindingMutation {
  expectedRunId: string;
  expectedAssessmentRevision: number;
  action: ReviewFindingAction;
  groupIds: string[];
  reason: string;
  disposition?: ReviewFindingDisposition;
  severity?: FindingSeverity;
  targetEventId?: string;
}

export interface ReviewDiscussion {
  matches: Record<string, { id: string; status: 'active' | 'resolved'; url: string }[]>;
  warnings: string[];
}

export interface ReviewPublication {
  key: string;
  status: 'pending' | 'posted' | 'uncertain';
  input: AddPrCommentInput;
  thread?: PrCommentThread;
  startedAt: string;
  error?: string;
}

export interface ReviewOptions {
  model?: string;
  perspectiveIds?: string[];
  skillIds?: string[];
  businessContext?: string;
}

export interface ReviewContextDiscovery {
  resources?: ReviewContextResource[];
  resourceWarnings?: string[];
  status: 'loaded' | 'empty' | 'failed';
  headSha: string | null;
  graphGeneratedAt: string | null;
  contextFingerprint: string;
  generatedAt: string;
  summary: string;
  requirements: Array<{ text: string; kind: 'documented' | 'inferred'; source: string; quote: string }>;
  questions: string[];
  sessionId?: string;
  requestedModel?: string;
  resolvedModel?: string | null;
  error?: string;
}

export interface ReviewContextResource {
  id: string;
  source: string;
  content: string;
  documented: boolean;
}

export interface ReviewImportOptions {
  autoReview?: boolean;
  reviewOptions?: ReviewOptions;
}

export interface ReviewRepositorySkills {
  repoId: string;
  repository: { name: string; remoteUrl: string } | null;
  targetBranch: string | null;
  baseSha?: string;
  skills: ReviewRun['context']['skills'];
  warnings: string[];
}

export interface ReviewRun {
  findingEvents?: ReviewFindingEvent[];
  id: string;
  revision: number;
  status: 'prepared' | 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
  options: ReviewOptions;
  providerId: string;
  model: string;
  perspectiveIds: string[];
  context: {
    discovery?: Pick<ReviewContextDiscovery, 'status' | 'sessionId' | 'contextFingerprint'>;
    resources?: ReviewContextResource[];
    fingerprint: string;
    skills: {
      id: string;
      name: string;
      source: string;
      content: string;
      fingerprint: string;
      perspectiveIds: string[];
      contentStatus?: 'not-loaded' | 'unavailable';
    }[];
    businessRequirements: string;
    requirements?: ReviewRequirement[];
    evidence: string;
    warnings: string[];
    baseSha?: string;
    mergeBaseSha?: string;
  };
  headSha: string | null;
  graphGeneratedAt: string | null;
  startedAt: string;
  finishedAt?: string;
  failures: Record<string, string>;
  /** Failure class per entry in `failures`, when the backend classified it. */
  failureClasses?: Record<string, ReviewFailureClass>;
  /** Why an interrupted run cannot resume (its evidence is stale). */
  resumeBlocked?: string;
}

export interface ReviewFindingGroup {
  id: string;
  finding: ReviewFinding;
  observations: ReviewFinding[];
  perspectiveIds: string[];
  skillIds: string[];
  disposition?: ReviewFindingDisposition;
  dispositionReason?: string;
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

/** Header roll-up counts for the board. */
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

/** The complete Project Review Board for one change. */
export interface ReviewBoard {
  contextDiscovery?: ReviewContextDiscovery;
  businessMatrix?: ReviewRequirementRow[];
  findingHistory?: ReviewFindingEvent[];
  possibleDuplicates?: { groupIds: string[]; reason: string }[];
  availablePerspectives?: PerspectiveSpec[];
  problem?: string;
  solution?: string;
  run?: ReviewRun;
  uniqueFindings?: ReviewFindingGroup[];
  analyses?: Record<string, PerspectiveAnalysis>;
  featureId: string;
  repoId: string;
  pull: PrReviewPull;
  worktreePath: string;
  baseBranch: string | null;
  changedFiles: number;
  model: ProjectModel;
  perspectives: ReviewPerspective[];
  recommendation: ReviewRecommendation;
  summary: ReviewBoardSummary;
  /** Source PR review revision the board was derived from. */
  reviewUpdatedAt: string;
  generatedAt: string;
}

/** One turn in the review-agent conversation. */
export interface ReviewBoardChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** One message in a refine-chat conversation (Bug Bash scenarios / New Task plan). */
export interface RefineChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** The settled outcome of one Bug Bash scenario refine turn. */
export interface BugBashRefineResult {
  reply: string;
  run: BugBashRun;
}

/** The settled outcome of one New Task plan refine turn. */
export interface NewTaskRefineResult {
  reply: string;
  run: NewTaskRun;
  /**
   * The complete revised plan the turn proposes, awaiting the user's consent,
   * or null when the turn only answered without proposing a change. The stored
   * plan is unchanged until the user accepts it (see `applyRefinedNewTaskPlan`).
   */
  proposal: string | null;
}

/**
 * The result of a "clarify the problem statement" turn: a clearer, well-scoped
 * rewrite of the problem plus the concrete pieces of information still missing.
 * Non-destructive — the UI offers these for the user to apply/insert.
 */
export interface NewTaskClarifyResult {
  /** The rewritten, well-scoped problem statement. */
  improvedProblem: string;
  /** Short phrases naming information still missing to plan confidently. */
  missingInfo: string[];
}

/** A plan-studio suggestion: what to ask or do next in the planning console. */
export interface NewTaskLivePlanSuggestion {
  kind: 'question' | 'next-step' | 'risk';
  text: string;
  /** Text inserted into the console when picked. */
  prompt: string;
}

/** One live-plan turn: the agent-ready plan distilled from the console discussion. */
export interface NewTaskLivePlan {
  title: string | null;
  summary: string | null;
  problem: string | null;
  plan: string;
  suggestions: NewTaskLivePlanSuggestion[];
}

/**
 * The analysed state of the focused perspective the reviewer is looking at,
 * handed to the agent so it can reason about the concrete findings/evidence on
 * screen instead of asking which code a question refers to.
 */
export interface ReviewBoardChatContext {
  status: ReviewStatus;
  risk: ReviewRisk;
  findings: ReviewFinding[];
}

/** The review agent's answer to a chat turn. */
export interface ReviewBoardChatReply {
  answer: string;
  /** A rating change the agent was convinced to make, or null. */
  ratingChange: ReviewBoardRatingChange | null;
}

/** A rating adjustment the review agent proposes after being convinced. */
export interface ReviewBoardRatingChange {
  perspectiveId: string;
  status: ReviewStatus;
  risk: ReviewRisk;
  summary: string;
  rationale: RationalePoint[];
  justification: string;
}

/** Outcome of one concrete inspection the reviewer performed for a lens. */
export type CheckStatus = 'pass' | 'concern' | 'na';

/** A single line-item in the reviewer's audit trail. */
export interface PerspectiveCheck {
  item: string;
  finding: string;
  status: CheckStatus;
}

/** A single labeled step in the reviewer's evidence-backed verdict rationale. */
export interface RationalePoint {
  label: string;
  detail: string;
}

/** The AI's verdict for a single perspective: rolled-up result + skip info. */
export interface PerspectiveAnalysis {
  requestedModel?: string;
  resolvedModel?: string;
  assessment?: 'concerns' | 'no-concerns' | 'insufficient-evidence' | 'not-applicable';
  runId?: string;
  attemptId?: string;
  /** Warm metasession or a one-off cold CLI process, when known. */
  transport?: ReviewTransport;
  perspectiveId: string;
  perspective: ReviewPerspective;
  skipped: boolean;
  skipReason: string | null;
  /** What the reviewer checked to justify the rating, or null when omitted. */
  summary: string | null;
  /** Evidence-backed labeled narrative justifying the rating. */
  rationale: RationalePoint[];
  /** Line-by-line audit trail of what was inspected and each outcome. */
  checks: PerspectiveCheck[];
}

/**
 * One streamed event from the server-side whole-board analysis pass. The
 * backend fans every perspective out across the warm metasession pool and emits
 * `analyzing` when a lens starts, then exactly one terminal `analyzed`/`failed`
 * per lens as it settles — all over a single streamed request, so the number
 * reviewed at once is bounded by the pool, not the browser's per-origin socket
 * cap.
 */
export type ReviewBoardPerspectiveEvent =
  | { type: 'analyzing'; perspectiveId: string; transport?: ReviewTransport }
  | { type: 'analyzed'; analysis: PerspectiveAnalysis }
  | { type: 'failed'; perspectiveId: string; error: string; failureClass?: ReviewFailureClass }
  | { type: 'retrying'; perspectiveId: string; attempt: number; error: string; failureClass: ReviewFailureClass; transport?: ReviewTransport }
  | { type: 'phase'; phase: 'preparing' | 'reviewing' }
  | ({ type: 'capacity' } & ReviewCapacityState)
  | { type: 'heartbeat'; at: string }
  | { type: 'done'; status?: ReviewRun['status'] };

/** Why a perspective could not be analysed; `connection` is client-side only. */
export type ReviewFailureClass = 'connection' | 'capacity' | 'timeout' | 'provider' | 'ai';

/** Warm metasession or a one-off cold CLI process. */
export type ReviewTransport = 'warm' | 'cold';

/** Warm-metasession availability a review run reports while it waits to dispatch. */
export interface ReviewCapacityState {
  state: 'waiting' | 'ready' | 'cold-fallback' | 'unavailable';
  ready: number;
  starting: number;
  target: number;
  reason?: string;
  waitedMs: number;
}

/** The lifecycle of one New Task agent run. */
export type NewTaskStatus =
  | 'draft'
  | 'planning'
  | 'planned'
  | 'implementing'
  | 'pr-created'
  | 'failed';

/** The specialization a New Task agent plays in a run. */
export type NewTaskAgentRole =
  | 'planner'
  | 'manager'
  | 'developer'
  | 'tester';

/** The lifecycle status of a single New Task agent. */
export type NewTaskAgentStatus = 'pending' | 'running' | 'done' | 'failed';

/** One agent in a New Task run's hierarchy, with its live metrics. */
export interface NewTaskAgent {
  sessionIds?: string[];
  id: string;
  parentId: string | null;
  role: NewTaskAgentRole;
  title: string;
  files: string[];
  status: NewTaskAgentStatus;
  /** Epoch-ms the current turn started, or null before it runs. */
  startedAt: number | null;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  credits: number | null;
}

/** One New Task run as returned by the backend. */
export interface NewTaskRun {
  id: string;
  featureId: string;
  problem: string;
  context: string;
  plan: string | null;
  status: NewTaskStatus;
  branch: string | null;
  prNumber: number | null;
  prUrl: string | null;
  reviewFeatureId: string | null;
  error: string | null;
  agents: NewTaskAgent[];
  /** The planner's persisted analysis trail (steps taken to reach the plan). */
  planLog: string[];
  /** Concise, planner-produced task title (renames the feature), or null. */
  title: string | null;
  /** One-to-two sentence solution summary used in the PR, or null. */
  summary: string | null;
  createdAt: string;
  updatedAt: string;
}

/** How a single file was affected by a New Task implementation. */
export type NewTaskFileChangeType =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed';

/** One file the New Task implementation changed, for the post-run summary. */
export interface NewTaskFileChange {
  path: string;
  changeType: NewTaskFileChangeType;
}

/** The unified diff and full current content of one changed file on the branch. */
export interface NewTaskFileDiff {
  path: string;
  diff: string;
  content: string;
}

/** One streamed line while a New Task plan/implement pass runs. */
export type NewTaskImplementEvent =
  | {
      type: 'activity';
      phase: 'planning' | 'implementing' | 'creating-pr' | 'done';
      line: string;
      agentId?: string;
    }
  | { type: 'agent'; agent: NewTaskAgent }
  | { type: 'done'; run: NewTaskRun; files?: NewTaskFileChange[] }
  | { type: 'failed'; error: string }
  | { type: 'cancelled' };

/** The lifecycle of one Bug Bash agent run. */
export type BugBashStatus =
  | 'draft'
  | 'generating'
  | 'generated'
  | 'running'
  | 'reported'
  | 'failed';

/** The verdict a tester reached for one scenario. */
export type BugBashScenarioStatus = 'pending' | 'pass' | 'fail' | 'blocked';

/**
 * Why a blocked scenario could not run. `permission` (missing access) is
 * triaged separately from environment/tooling/other "couldn't attempt" cases.
 */
export type BugBashBlockedReason =
  | 'permission'
  | 'environment'
  | 'tooling'
  | 'other';

/** One edge-case scenario the analyst proposed for the feature. */
export interface BugBashScenario {
  id: string;
  title: string;
  input: string;
  steps: string[];
  expectedOutput: string;
  confirmation: string;
  status: BugBashScenarioStatus;
  observations: string;
  /** Whether a tester actually executed the steps. */
  ran: boolean;
  /** The concrete output/behaviour the tester observed. */
  actualOutput: string;
  /** For a blocked scenario, the category of blocker; null otherwise. */
  blockedReason: BugBashBlockedReason | null;
  /** The tester agent id that executed this scenario, or null. */
  testerId: string | null;
  /** Free-form diagnostic/telemetry detail surfaced on demand. */
  diagnostics: string;
  /** A runnable script/code a developer can run locally to reproduce it. */
  reproScript: string;
  /**
   * Evidence artefacts a pass/fail verdict is missing (actual output,
   * diagnostics/logs, or a repro script), as flagged by the evidence auditor.
   * Empty when fully evidenced or when none is required.
   */
  evidenceGaps: string[];
}

/** The specialization a Bug Bash agent plays in a run. */
export type BugBashAgentRole = 'analyst' | 'lead' | 'tester' | 'auditor';

/** The lifecycle status of a single Bug Bash agent. */
export type BugBashAgentStatus = 'pending' | 'running' | 'done' | 'failed';

/** One agent in a Bug Bash run's hierarchy, with its live metrics. */
export interface BugBashAgent {
  sessionIds?: string[];
  id: string;
  parentId: string | null;
  role: BugBashAgentRole;
  title: string;
  scenarioIds: string[];
  status: BugBashAgentStatus;
  startedAt: number | null;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  credits: number | null;
}

/** One Bug Bash run as returned by the backend. */
export interface BugBashRun {
  history?: {
    sequence: number; startedAt: string; finishedAt: string; limited: boolean;
    scenarios: { id: string; title: string; status: BugBashScenarioStatus; ran: boolean; evidence: 'missing' | 'recorded' | 'unverified' }[];
  }[];
  id: string;
  featureId: string;
  featureInfo: string;
  setupInfo: string;
  otherInfo: string;
  prerequisites: BugBashPrerequisite[];
  scenarios: BugBashScenario[];
  report: string | null;
  status: BugBashStatus;
  error: string | null;
  agents: BugBashAgent[];
  createdAt: string;
  updatedAt: string;
}

/** A dynamically-generated prerequisite question the user answers before a run. */
export interface BugBashPrerequisite {
  id: string;
  question: string;
  detail: string;
  options: string[];
  answer: string;
}

/** The free-text inputs that seed a Bug Bash run. */
export interface BugBashInputs {
  featureInfo: string;
  setupInfo: string;
  otherInfo: string;
}

/** One streamed line while a Bug Bash generate/run pass runs. */
export type BugBashStreamEvent =
  | {
      type: 'activity';
      phase: 'generating' | 'running' | 'reporting' | 'done';
      line: string;
      agentId?: string;
    }
  | { type: 'agent'; agent: BugBashAgent }
  | {
      type: 'scenario';
      progress: { id: string; status: BugBashScenarioStatus | 'running' };
    }
  | { type: 'done'; run: BugBashRun }
  | { type: 'failed'; error: string }
  | { type: 'cancelled' };

/**
 * A single live activity line streamed while a perspective is being analysed.
 * `sessionId` identifies the metasession; a new id means a fresh run/attempt,
 * so the client resets the accumulated activity for that perspective.
 */
export interface ReviewBoardActivity {
  featureId: string;
  perspectiveId: string;
  sessionId: string;
  line: string;
}


/** A single comment within a review thread on the pull request. */
export interface PrComment {
  id: string;
  author: string | null;
  authorAvatarUrl: string | null;
  body: string;
  createdAt: string | null;
  reactions: PrReaction[];
}

/** An emoji reaction available on PR comments (GitHub's set; Azure maps 👍). */
export type PrReactionContent =
  | 'THUMBS_UP'
  | 'THUMBS_DOWN'
  | 'LAUGH'
  | 'HOORAY'
  | 'CONFUSED'
  | 'HEART'
  | 'ROCKET'
  | 'EYES';

/** The ordered reaction set the UI offers, each with its display emoji. */
export const PR_REACTION_EMOJI: Record<PrReactionContent, string> = {
  THUMBS_UP: '👍',
  THUMBS_DOWN: '👎',
  LAUGH: '😄',
  HOORAY: '🎉',
  CONFUSED: '😕',
  HEART: '❤️',
  ROCKET: '🚀',
  EYES: '👀',
};

/** An aggregated reaction on a comment. */
export interface PrReaction {
  content: PrReactionContent;
  count: number;
  viewerReacted: boolean;
}

/** A review thread on the PR, anchored to a file + line when inline. */
export interface PrCommentThread {
  id: string;
  path: string | null;
  line: number | null;
  status: PrCommentThreadStatus;
  comments: PrComment[];
}

/**
 * Payload posting a new comment from the file popup. `path`/`line` anchor the
 * comment to a new/right-side line; omit both to post a PR-level comment when
 * no precise anchor is available.
 */
export interface AddPrCommentInput {
  publicationKey?: string;
  expectedRunId?: string;
  expectedAssessmentRevision?: number;
  path?: string;
  line?: number;
  body: string;
  expectedHeadSha?: string;
}

/** Result returned after approving the pull request from the review page. */
export interface PrApprovalResult {
  approved: true;
  state: 'approved';
  reviewer?: string;
  alreadyApproved?: boolean;
}

export interface PrDescriptionExportResult {
  updated: true;
  url: string;
}

export interface ManagedWorktree {
  removal?: { status: 'queued' | 'deleting' | 'failed'; message: string };
  path: string;
  branch: string | null;
  repoId: string;
  repoName: string;
  pullNumber: number | null;
}

/**
 * One on-disk worktree that deleting a feature (and its descendants) would
 * remove — a session's own dedicated worktree, or a PR-review checkout —
 * described by the local branch it holds so the user can consent first.
 */
export interface FeatureDeletionWorktree {
  featureId: string;
  sessionId: string | null;
  path: string;
  branch: string | null;
}

/** A repository available to pick from a provider before it is added. */
export interface RemoteRepo {
  provider: RepoProvider;
  name: string;
  remoteUrl: string;
  defaultBranch: string | null;
}

/**
 * An open pull request on a repository's provider. The user picks one to
 * review; the backend checks its branch out into a dedicated git worktree and
 * creates a feature whose sessions run there.
 */
export interface RemotePullRequest {
  provider: RepoProvider;
  /** Provider-native PR identifier (GitHub PR number / Azure pullRequestId). */
  number: number;
  title: string;
  url: string;
  /** Head/source branch name. */
  sourceBranch: string;
  /** Author's display name or login, when known. */
  author: string | null;
  /**
   * Author's provider-native handle — the GitHub login (git username) or the
   * Azure DevOps unique name. Null/absent when the provider doesn't expose it.
   * The "team" roster is configured against this stable handle.
   */
  authorLogin?: string | null;
  /**
   * ISO-8601 timestamp of when the PR was opened (GitHub `createdAt`, Azure
   * `creationDate`); null/absent when the provider did not report it. Used to
   * show how long a PR has been in review.
   */
  createdAt?: string | null;
  /** Author's avatar image URL; null/absent when unknown. */
  authorAvatarUrl?: string | null;
  /** Pull-request description/body, or null when absent. */
  body?: string | null;
  /** True when the signed-in user opened this pull request. */
  isAuthor?: boolean;
  /** True when the signed-in user is a requested reviewer. */
  isReviewer?: boolean;
}

/** Server-side scope for listing pull requests. */
export type PullFilter = 'mine' | 'assigned' | 'all';

/** An Azure DevOps work item importable into the Planner. */
export interface RemoteWorkItem {
  provider: 'azure-devops';
  id: number;
  title: string;
  url: string;
  /** Work-item type, e.g. `Bug`, `Task`, `User Story`. */
  type: string;
  /** Current workflow state, e.g. `Active`, `New`. */
  state: string;
  /** Display name of the assignee, or null when unassigned. */
  assignedTo: string | null;
  /** Plain-text work-item description, or null when absent. */
  description: string | null;
}

/** A GitHub issue importable into the Planner. */
export interface RemoteIssue {
  provider: 'github';
  number: number;
  title: string;
  url: string;
  state: string;
  author: string | null;
  assignees: string[];
  labels: string[];
  createdAt: string | null;
}

/** Server-side scope for listing issues. */
export type IssueFilter = 'mine' | 'assigned' | 'all';

/** Narrowing options for importing Azure DevOps work items into the Planner. */
export interface WorkItemFilter {
  /** `me` scopes to the signed-in user; `all` to the whole project. */
  assignedTo: 'me' | 'all';
  /** Exact workflow state (e.g. `Active`); blank means "any non-closed". */
  state: string;
  /** Area path; matched hierarchically. */
  area: string;
  /** Iteration path; matched hierarchically. */
  iteration: string;
  /** A single tag the item must carry. */
  tag: string;
}

/** How a picked remote repo becomes a workspace repository. */
export type RepoProvisionMode = 'clone' | 'existing';

export interface AddRepositoryInput {
  provider: RepoProvider;
  remoteUrl: string;
  name: string;
  defaultBranch?: string | null;
  localPath: string;
  mode: RepoProvisionMode;
}

/** A clone running in the background (POST /repos/clone-jobs). */
export interface RepoCloneJob {
  id: string;
  name: string;
  remoteUrl: string;
  localPath: string;
  status: 'cloning' | 'done' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  repository: Repository | null;
}

export interface Feature {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  summary: string | null;
  repoId: string | null;
  /** Overrides the session working directory (e.g. a PR review worktree). */
  checkoutPath: string | null;
  /**
   * Parent feature this one nests under in the explorer tree; null for a
   * top-level feature. Set when a PR review is opened from within a feature.
   */
  parentFeatureId?: string | null;
  /**
   * Subcategory group this feature is placed inside; null for a feature that
   * is not inside any subcategory. Mutually exclusive with parentFeatureId.
   */
  parentGroupId?: string | null;
  /** Sort position among sibling features in the same repository group. */
  orderIndex?: number;
}

/** Request to move a feature to a repository group and position (drag-and-drop). */
export interface MoveFeatureInput {
  id: string;
  targetRepoId: string | null;
  targetIndex: number;
  /** When set, nest the feature under this parent feature. Null moves it to the top level. */
  targetParentFeatureId?: string | null;
  /** When set, place the feature inside this subcategory group (takes precedence). */
  targetParentGroupId?: string | null;
}

export type SessionStatus =
  | 'created'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type SessionKind = 'dev' | 'meta';

/** Lifecycle of a prompt, used to pick its status icon. */
export type PromptStatus = 'answered' | 'answering' | 'unanswered';

/** One user prompt from a CLI session's recorded history, with its answer. */
export interface SessionPrompt {
  /** Zero-based turn index within the session, oldest first. */
  index: number;
  /** The text the user asked on this turn. */
  text: string;
  /** ISO timestamp when the prompt was recorded (empty when unknown). */
  at: string;
  /** The assistant's recorded reply, or null when none is stored yet. */
  response: string | null;
  /** Lifecycle status for the status icon. */
  status: PromptStatus;
  /** ISO timestamp the answer completed, or null when not derivable. */
  answeredAt: string | null;
  /** Wall-clock milliseconds from prompt to answer, or null when unknown. */
  durationMs: number | null;
  /**
   * True for live prompt/response evidence the CLI store has not saved yet.
   */
  pending?: boolean;
  queued?: boolean;
}

export interface Session {
  id: string;
  featureId: string;
  name: string | null;
  provider: string;
  githubAccount?: string | null;
  requestedModel: string;
  resolvedModel: string | null;
  status: SessionStatus;
  kind: SessionKind;
  scope?: 'feature' | 'internal';
  prompt: string;
  /** Fallback work/query title derived from CLI history when prompt is empty. */
  workTitle?: string | null;
  worktreePath?: string | null;
  branch?: string | null;
  usageFilePath: string;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  exitCode: number | null;
  /** Container group this session lives in; null = directly under the feature. */
  groupId?: string | null;
  /** Sort position among its siblings (sessions and groups share the space). */
  orderIndex?: number;
  /**
   * Immutable, workspace-global creation ordinal. Drives the "Session #N"
   * fallback label so it stays fixed when a session is moved between features
   * or reordered. Null for legacy sessions predating the field (the tree then
   * falls back to positional numbering).
   */
  seq?: number | null;
}

/** What a tree group represents: a plain folder or a pull-request container. */
export type TreeGroupKind = 'subcategory' | 'pr';

/** A container node under a feature (subcategory folder or PR). */
export interface TreeGroup {
  id: string;
  featureId: string;
  parentGroupId: string | null;
  kind: TreeGroupKind;
  name: string;
  prNumber: number | null;
  prUrl: string | null;
  orderIndex: number;
  createdAt: string;
}

/** Request to create a new group under a feature (optionally nested). */
export interface CreateGroupInput {
  parentGroupId?: string | null;
  kind: TreeGroupKind;
  name: string;
  prNumber?: number | null;
  prUrl?: string | null;
}

/** The two kinds of movable tree node. */
export type TreeNodeType = 'session' | 'group';

/** Request to move a session or group to a new container and position. */
export interface MoveNodeInput {
  type: TreeNodeType;
  id: string;
  targetFeatureId: string;
  targetParentGroupId: string | null;
  targetIndex: number;
}

/**
 * The working directory and git branch a feature's sessions run in — the PR
 * worktree/branch for a PR-review feature, otherwise the repo checkout and its
 * current branch. Used to warn about the branch a cross-feature move switches a
 * session to.
 */
export interface FeatureEnvironment {
  cwd: string | null;
  branch: string | null;
  worktrees?: { id: string; checkoutPath: string; ref: string }[];
}

/** How a session touched a file, mirrored from the CLI store. */
export type SessionFileTool = 'create' | 'edit';

/** A file a session created or edited, surfaced under the session in the tree. */
export interface SessionFile {
  path: string;
  name: string;
  dir: string;
  tool: SessionFileTool;
  firstSeenAt: string;
}

/** How a path in a session's checkout differs from HEAD. */
export type WorkingChangeKind = 'modified' | 'added' | 'deleted' | 'untracked' | 'typechange' | 'conflicted' | 'submodule';

export interface WorkingFileActions {
  hunks: boolean;
  stage: boolean;
  unstage: boolean;
  revert: boolean;
}

export interface WorkingChangeFile {
  path: string;
  kind: WorkingChangeKind;
  staged: boolean;
  unstaged: boolean;
  additions: number | null;
  deletions: number | null;
  binary: boolean;
  touchedBySession: boolean;
  actions: WorkingFileActions;
  note: string | null;
}

export interface WorkingUndoEntry {
  id: string;
  label: string;
  at: string;
  paths: string[];
}

export interface WorkingChanges {
  root: string;
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  files: WorkingChangeFile[];
  truncated: boolean;
  untrackedScanned: boolean;
  compare: { provider: 'azure-devops' | 'github'; url: string } | null;
  undo: WorkingUndoEntry[];
}

export interface WorkingHunk {
  id: string;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

export interface WorkingFileDiff {
  path: string;
  kind: WorkingChangeKind;
  token: string;
  unstaged: WorkingHunk[];
  staged: WorkingHunk[];
  binary: boolean;
  tooLarge: boolean;
  document: { format: 'docx'; before: string; after: string } | null;
  actions: WorkingFileActions;
  note: string | null;
}

export type WorkingChangeAction = 'stage' | 'unstage' | 'revert';

export interface WorkingActionResult {
  diff: WorkingFileDiff;
  undo: WorkingUndoEntry | null;
}

export interface PreviewCommit {
  sha: string;
  subject: string;
  author: string;
  at: string;
}

export interface PreviewFile {
  path: string;
  kind: 'added' | 'modified' | 'deleted' | 'typechange';
  additions: number | null;
  deletions: number | null;
  binary: boolean;
  /** Has edits not committed yet. */
  uncommitted: boolean;
  touchedBySession: boolean;
  /** A test file by path convention. */
  test: boolean;
}

/** The pull request a session's checkout would open now (target branch → working tree). */
export interface PullRequestPreview {
  root: string;
  branch: string | null;
  base: string | null;
  mergeBase: string | null;
  commits: PreviewCommit[];
  commitCount: number;
  files: PreviewFile[];
  truncated: boolean;
  additions: number;
  deletions: number;
  compare: { provider: 'azure-devops' | 'github'; url: string } | null;
}

/** A changed file's current content, for a rendered preview. */
export interface PreviewFileContent {
  path: string;
  exists: boolean;
  tooLarge: boolean;
  /** UTF-8 text, or base64 for images. */
  content: string;
  encoding: 'utf8' | 'base64';
}

/** A file a session created or edited, inside or outside its folder. */
export interface SessionTouchedFile {
  path: string;
  name: string;
  insideFolder: boolean;
}

export interface SessionFileList {
  cwd: string;
  files: SessionTouchedFile[];
}

export interface PreviewFileDiff {
  path: string;
  hunks: WorkingHunk[];
  binary: boolean;
  tooLarge: boolean;
  /** A Word document's extracted text at the PR's base and now. */
  document: { format: 'docx'; before: string; after: string } | null;
}

/** A session's change as a file graph (same nodes/edges as the PR review change graph). */
export interface SessionChangeGraph {
  root: string;
  branch: string | null;
  base: string | null;
  projects: ChangeGraphProject[];
  nodes: ChangeGraphNode[];
  edges: ChangeGraphEdge[];
}

export interface SessionChangeExplanation {
  path: string;
  whatItDoes: string[];
  whatChanged: string[];
}

/** A project in a session's Code graph: changed, or depending on changed code. */
export interface ImpactProject {
  id: string;
  name: string;
  role: 'changed' | 'impacted';
  depth: number;
  via: string | null;
  test: boolean;
  changedFiles: string[];
  dependents: number;
  /** Changed types this project's code mentions (projects using the change). */
  uses: string[];
  /** How many of its files mention a changed type. */
  usageFiles: number;
}

/** A session's change as a project-level impact graph of the repository. */
export interface SessionCodeGraph {
  root: string;
  branch: string | null;
  base: string | null;
  projects: ImpactProject[];
  /** `from` references (depends on) `to`. */
  edges: Array<{ from: string; to: string }>;
  totalProjects: number;
  hiddenImpacted: number;
  unmappedFiles: string[];
  /** The changed types looked for in other projects. */
  symbols: string[];
}

export interface SessionImpactExplanation {
  projectId: string;
  impact: string[];
  risks: string[];
  verify: string[];
}

/** The three layers of the shared-context store, most general to most specific. */
export type ContextScope = 'workspace' | 'repo' | 'feature';

/** How a shared-context document's current content was last produced. */
export type ContextUpdatedBy = 'merge' | 'manual' | 'import';

/**
 * Lifecycle phase of an in-flight shared-context update, streamed live so the UI
 * can animate the otherwise-invisible background merge (generate → save →
 * live-push). `idle` is the terminal frame.
 */
export type ContextStatusPhase = 'generating' | 'saving' | 'sharing' | 'idle';

/** A single live status frame for a scope's context document. */
export interface ContextStatus {
  scope: ContextScope;
  scopeId: string;
  phase: ContextStatusPhase;
}

/** A single curated shared-context document for one scope. */
export interface SharedContextDoc {
  scope: ContextScope;
  scopeId: string;
  content: string;
  updatedAt: string;
  updatedBy: ContextUpdatedBy;
}

export interface UsageTotals {
  sessions: number;
  inputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  cost: number | null;
  credits: number | null;
  nanoAiu: number | null;
  knownCost?: number;
  knownCredits?: number;
  knownNanoAiu?: number;
  unavailableCharges?: number;
  usdEstimate?: number | null;
}

export type UsageOrigin = 'ide' | 'user' | 'agent';

/** One labelled step of a background activity, with known AIC. */
export interface ActivityUsageDetail {
  label: string;
  operations: number;
  /** Operations without reported AIC (unknown, not zero). */
  unavailable: number;
  nanoAiu: number;
}

/** AIC spent by one kind of background activity (e.g. Review board). */
export interface ActivityUsage extends ActivityUsageDetail {
  activity: string;
  inputTokens: number;
  outputTokens: number;
  details: ActivityUsageDetail[];
}

export interface GroupInfo {
  id: string;
  name: string;
  kind: TreeGroupKind;
  parentGroupId: string | null;
}

export interface ModelBreakdown extends UsageTotals {
  model: string;
}

export interface ProviderBreakdown extends UsageTotals {
  provider: string;
}

export interface DailyBreakdown extends UsageTotals {
  day: string;
}

/**
 * Real per-MCP-server tool-call I/O, measured by the launch proxy that wraps
 * each configured MCP server. MCP servers do not consume model tokens, so this
 * breakdown is reported in transport bytes/calls/latency, not {@link UsageTotals}.
 */
export interface McpServerBreakdown {
  server: string;
  provider?: string;
  origin?: 'built-in' | 'configured' | 'unknown';
  inputTokens?: number | null;
  outputTokens?: number | null;
  nanoAiu?: number | null;
  credits?: number | null;
  attribution?: 'reported' | 'unavailable' | 'partial';
  calls: number;
  inputBytes: number;
  outputBytes: number;
  durationMs: number;
  firstCallAt?: string | null;
  lastCallAt?: string | null;
  tools?: McpToolBreakdown[];
}

export interface McpToolBreakdown {
  tool: string;
  calls: number;
  firstCallAt: string | null;
  lastCallAt: string | null;
}

export interface SessionBreakdown extends UsageTotals {
  sessionId: string;
  /** false when the session has no usage rows yet (zeros are a placeholder, not a measurement). */
  usageRecorded?: false;
  groupId: string | null;
  origin: UsageOrigin;
  provider: string;
  kind: SessionKind;
  status: SessionStatus;
  startedAt: string | null;
  endedAt: string | null;
  /** Active wall-clock time on this session, in milliseconds. */
  activeMs: number;
  /**
   * Human label for a session with no persisted record (a warm-ACP agent run);
   * null/absent for real sessions, whose name is resolved from the session list.
   */
  label?: string | null;
}

export interface FeatureTiming {
  totalActiveMs: number;
}

export interface FeatureUsage {
  totals: UsageTotals;
  groups: GroupInfo[];
  byModel: ModelBreakdown[];
  byProvider: ProviderBreakdown[];
  byDay: DailyBreakdown[];
  bySession: SessionBreakdown[];
  byMcpServer: McpServerBreakdown[];
  /** Usage retained from deleted sessions; already included in totals, no session row. */
  retained?: UsageTotals;
  timing: FeatureTiming;
}

export interface WorkspaceStats {
  totals: UsageTotals;
  activeSessions: number;
  totalSessions: number;
}

export interface UsageSummaryNode {
  totals: UsageTotals;
  state: 'none' | 'empty' | 'complete' | 'partial' | 'unavailable';
  sessionsWithoutUsage: number;
}

export interface FeatureUsageSummary extends UsageSummaryNode {
  featureId: string;
  groups: Record<string, UsageSummaryNode>;
}

export interface UsageSummary {
  features: Record<string, FeatureUsageSummary>;
  unattributed: UsageSummaryNode | null;
}

/** The IDE's own AI (meta-session) usage — assistant overhead, not dev cost. */
export interface IdeUsage {
  totals: UsageTotals;
  byModel: ModelBreakdown[];
  byDay: DailyBreakdown[];
}

/** Rollup bucket size for the consolidated Usage view. */
export type UsageGranularity = 'day' | 'week' | 'month' | 'year';

/** Which slice of usage a rollup describes. */
export type UsageRollupScope = 'workspace' | 'ide' | 'feature';

/** One consolidated time bucket (a day, ISO week, month or calendar year). */
export interface UsagePeriod extends UsageTotals {
  key: string;
  start: string;
  end: string;
  label: string;
}

/**
 * Consolidated usage over a scope, bucketed by the requested granularity and
 * broken down by model and provider. Includes usage retained from deleted
 * sessions/features and all metasession overhead, so totals never shrink when
 * history is pruned.
 */
export interface UsageRollup {
  scope: UsageRollupScope;
  granularity: UsageGranularity;
  totals: UsageTotals;
  periods: UsagePeriod[];
  byModel: ModelBreakdown[];
  byProvider: ProviderBreakdown[];
  byMcpServer: McpServerBreakdown[];
}

/**
 * A single IDE metasession usage snapshot: which model burned credits, why
 * (purpose/label) and how much, so the Usage view can explain IDE overhead.
 */
export interface MetaUsageActivity {
  sessionId: string;
  featureId: string | null;
  providerId: string;
  requestedModel: string;
  resolvedModel: string | null;
  transport: string;
  providerSessionId: string | null;
  purpose: string | null;
  label: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  nanoAiu: number | null;
  credits: number | null;
  capturedAt: string;
}

/** `/usage/ide/activity` response: the recent IDE metasession feed. */
export interface IdeActivityFeed {
  records: MetaUsageActivity[];
}

/**
 * Signed-in Copilot plan AI-credit budget, as surfaced by the CLI `/usage`
 * panel: how much of the monthly allowance is used, the total, what remains,
 * and when it resets. AIC figures are whole AI credits (not nano).
 */
export interface PlanUsage {
  percentUsed: number;
  usedAic: number;
  totalAic: number;
  availableAic: number;
  resetInDays: number | null;
  sessionAic: number | null;
  capturedAt: string;
}

/**
 * Whether the backend has a plan snapshot yet. Capturing one boots a Copilot
 * TUI and takes tens of seconds, so "no data" is normal at startup and must be
 * distinguishable from a capture that actually failed.
 */
export type PlanUsageStatus = 'capturing' | 'ready' | 'unavailable';

/** `/usage/plan` response: the snapshot plus why it may be missing. */
export interface PlanUsageState {
  status: PlanUsageStatus;
  usage: PlanUsage | null;
  error: string | null;
}

export interface FeatureSummary {
  featureId: string;
  content: string;
  createdAt: string;
}

export interface CheckpointSummary {
  number: number;
  title: string;
  overview: string;
  createdAt: string;
}

export interface SessionWorkSummary {
  sessionId: string;
  prompt: string;
  status: SessionStatus;
  createdAt: string;
  summary: string | null;
  checkpoints: CheckpointSummary[];
}

export interface FeatureWorkSummary {
  featureId: string;
  sessions: SessionWorkSummary[];
}

export interface ProviderInfo {
  id: string;
  /** Whether this provider's CLI is installed and enabled on this machine. */
  installed: boolean;
  automation?: ProviderAutomationReadiness;
}

export interface ModelInfo {
  id: string;
  label: string;
}

/**
 * One selectable metasession model as advertised by the Agency/Copilot CLI,
 * with the CLI's own pricing hints so the Settings picker can show what a model
 * costs before it is chosen.
 */
export interface MetaModelOption {
  id: string;
  name: string;
  description: string;
  /** Premium-request multiplier as a number (`"15x"` → `15`), else `null`. */
  usageMultiplier: number | null;
  /** Raw multiplier label as reported by the CLI (`"15x"`), else `null`. */
  usageLabel: string | null;
  /** Coarse price bucket (`low` / `medium` / `high`), when reported. */
  priceCategory: string | null;
  /** Whether the account may use this model. */
  enabled: boolean;
}

/** One MCP server entry; `spec` round-trips the provider config verbatim. */
export type McpOperation = 'add' | 'edit' | 'remove' | 'toggle' | 'tools' | 'toolToggle' | 'restart';

export interface McpCapability {
  supported: boolean;
  reason: string | null;
}

export type McpCapabilities = Record<McpOperation, McpCapability>;

export interface McpProviderInfo {
  id: string;
  label?: string;
  description?: string;
  kind?: 'cli' | 'app';
  capabilities?: McpCapabilities;
  documentationUrl?: string;
}

export interface McpServerEntry {
  name: string;
  description?: string;
  spec: Record<string, unknown>;
  catalog?: boolean;
  providerLabel?: string;
  origin?: 'app' | 'agency-built-in' | 'custom';
  builtinName?: string;
  authentication?: McpCapability;
  commandPreview?: string;
  authState?: {
    /** `rejected`: credentials were presented and refused (HTTP 401/403). */
    state: 'unknown' | 'required' | 'expired' | 'rejected' | 'ready';
    checkedAt: string | null;
    message: string;
    interrupted?: boolean;
  };
  configurationSources?: Array<{
    kind: 'resolved' | 'global';
    source: string;
    scope: string;
    spec: Record<string, unknown>;
    enabled?: boolean;
  }>;
  configurationConflict?: boolean;
  tools?: McpToolEntry[];
  toolDiscovery?: McpToolDiscovery;
  displayName?: string;
  source?: string;
  scope?: string;
  enabled?: boolean;
  capabilities?: McpCapabilities;
}

export interface McpToolEntry {
  name: string;
  description: string | null;
  enabled: boolean;
}

export interface McpAuthenticationJob {
  id: string;
  serverName: string;
  status: 'pending' | 'completed' | 'failed' | 'cancelled';
  message: string;
  authUrl: string | null;
  deviceCode: string | null;
  expiresAt: string;
  server?: McpServerEntry;
}

export interface McpCommandOptionsInfo {
  command: string;
  options: Array<{ flag: string; description: string; valueHint?: string; choices?: string[] }>;
  examples: string[];
  cachedAt: string | null;
  stale: boolean;
  message?: string;
}

export type McpToolDiscoveryStatus = 'ok' | 'failed' | 'skipped';

export interface McpToolDiscovery {
  status: McpToolDiscoveryStatus;
  message: string | null;
  output: string[];
  authRequired?: boolean;
  authUrl?: string | null;
  authenticationInterrupted?: boolean;
}

export type McpServerConnectionStatus =
  | 'connected'
  | 'auth-required'
  | 'error'
  | 'disabled'
  | 'unsupported';

export interface McpServerStatus {
  name: string;
  status: McpServerConnectionStatus;
  toolCount: number;
  authRequired: boolean;
  authUrl: string | null;
  message: string | null;
  /**
   * When a live probe failed, the ordered self-heal steps that were attempted
   * (initial probe, retries, then a best-effort AI diagnosis). Surfaced so the
   * UI can explain, on click, exactly what was tried before giving up.
   */
  healAttempts?: McpHealAttempt[];
}

/** The outcome of a single self-heal step attempted on a failing connection. */
export type McpHealOutcome = 'recovered' | 'failed' | 'info';

/** One recovery step attempted while self-healing a failed MCP connection. */
export interface McpHealAttempt {
  action: string;
  outcome: McpHealOutcome;
  detail: string | null;
}

/** MCP configuration currently seen for a provider. */
export interface ProviderMcpConfig {
  providerId: string;
  configPath: string;
  exists: boolean;
  servers: McpServerEntry[];
  notices?: string[];
  capabilities?: McpCapabilities;
  /** Full backend inspection budget including process cleanup overhead. */
  inspectionTimeoutMs?: number;
  /** Set after a global built-in change: running sessions still on the previous configuration. */
  pendingSessionRestart?: { runningSessions: number };
}

/** Add/update payload for a single MCP server entry (upsert by name). */
export interface McpServerInput {
  name: string;
  spec: Record<string, unknown>;
}

export interface McpApplyResult {
  config: ProviderMcpConfig;
  server: McpServerEntry;
  liveReloadedSessions: number;
  liveReloadCommand: string | null;
  message?: string;
}

export interface StoredUsage extends UsageTotals {
  chargeProvenance?: 'reported' | 'estimated' | 'unavailable';
  chargeUnit?: 'aic' | null;
  nativeSessionId?: string;
  nativeMessageId?: string;
  sessionId: string;
  featureId: string;
  turnIndex: number;
  kind: SessionKind;
  provider: string;
  requestedModel: string;
  resolvedModel: string;
  operation: string;
  serviceRequestId: string | null;
  startedAt: string;
  endedAt: string;
}

export interface ImportableSession {
  externalId: string;
  provider: string;
  title: string;
  cwd: string | null;
  repository: string | null;
  branch: string | null;
  model: string | null;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ImportSessionInput {
  provider: string;
  externalId: string;
}

export type ConfigValue = unknown;

/**
 * Structural metadata for a single setting, mirrored from the backend
 * (`config-schema-describe.ts`). Lets the Settings UI render the right control
 * for every setting without hardcoding any module's shape.
 */
export type FieldMetaKind =
  | 'string'
  | 'number'
  | 'boolean'
  | 'enum'
  | 'array'
  | 'object'
  | 'unknown';

export interface FieldMeta {
  kind: FieldMetaKind;
  optional?: boolean;
  nullable?: boolean;
  description?: string;
  default?: ConfigValue;
  min?: number;
  max?: number;
  int?: boolean;
  minLength?: number;
  maxLength?: number;
  options?: string[];
  element?: FieldMeta;
  fields?: Record<string, FieldMeta>;
}

export interface CommandCatalogEntry {
  id: string;
  label: string;
  category: 'provider' | 'repository' | 'mcp' | 'installer' | 'internal' | 'user-owned';
  description: string;
  config?: { namespace: string; keys: readonly string[] };
  required: readonly string[];
  sources: readonly string[];
  owner?: 'module' | 'native' | 'internal' | 'user';
  settingsLink?: 'mcp' | 'automations';
}

export interface ConfigResponse {
  namespaces: string[];
  defaults: Record<string, Record<string, ConfigValue>>;
  /** Per-namespace schema metadata; present on newer backends. */
  schema?: Record<string, FieldMeta>;
  current: Record<string, Record<string, ConfigValue>>;
  overrides: Record<string, Record<string, ConfigValue>>;
}

/** Result of persisting or resetting one namespace's overrides. */
export interface ConfigUpdateResult {
  namespace: string;
  effective: Record<string, ConfigValue>;
  override: Record<string, ConfigValue>;
  requiresRestart: boolean;
}

/** Lifecycle state of a single warm metasession. */
export type MetaSessionState = 'warming' | 'idle' | 'busy';

/** One warm turn a session served — the evidence behind its usage history. */
export interface MetaSessionTurn {
  /** Epoch ms the turn completed. */
  at: number;
  /** Routing purpose the turn served — its "where in the IDE". */
  purpose: string;
  /** Agent the turn worked for (e.g. `review-board`); absent for IDE work. */
  agentId?: string;
  /**
   * Human-readable description of the concrete work the turn performed (e.g.
   * "Repository analysis"). Absent when the caller supplied no label — the UI
   * then falls back to the purpose.
   */
  label?: string;
  /** Input tokens the turn consumed. */
  inputTokens: number;
  /** Output tokens the turn produced. */
  outputTokens: number;
  /** Capped preview of the inline prompt the IDE sent, when non-empty. */
  prompt?: string;
  /** Capped preview of the assistant text the turn streamed back, when any. */
  response?: string;
}

/**
 * The turn a warm session is running right now: the inline prompt the IDE sent
 * and the assistant text streamed back so far. Present only while the session
 * is busy serving a turn, so the UI can show the live conversation.
 */
export interface MetaSessionLiveTurn {
  purpose: string;
  /** Agent the in-flight turn works for; absent for IDE work. */
  agentId?: string;
  label?: string;
  /** Preview of the inline prompt the IDE sent (the first 2,000 characters; IDE → AI). */
  prompt: string;
  /** Full prompt length; absent from older servers, where `prompt` is complete. */
  promptChars?: number;
  /** The most recent assistant text streamed back (the last 16,000 characters; AI → IDE). */
  response: string;
  /** Total characters streamed so far; absent from older servers. */
  responseChars?: number;
  /** Tool-call and thinking lines streamed so far (most recent last, bounded). */
  activity?: string[];
  /** Epoch ms the turn began running. */
  startedAt: number;
}

/** Live status of one warm metasession, for per-session status surfaces. */
export interface MetaSessionInfo {
  /** Being replaced; still finishing its turn or exiting. */
  retiring?: boolean;
  /** Stable id within the pool's lifetime (e.g. `s1`, `s2`). */
  id: string;
  /** What the session is doing right now. */
  state: MetaSessionState;
  /** Warm turns this specific session has served. */
  served: number;
  /** Epoch ms when the session began booting. */
  startedAt: number;
  /** Epoch ms of the most recent lease/turn, or null if never used. */
  lastActiveAt: number | null;
  /** Cumulative input tokens across every turn this session served. */
  inputTokens: number;
  /** Cumulative output tokens across every turn this session served. */
  outputTokens: number;
  /** Most recent turns (oldest first) with where-used and per-turn tokens. */
  history: MetaSessionTurn[];
  /**
   * The turn this session is running right now (prompt + streamed response).
   * Present only while busy, so the UI can show the live conversation.
   */
  live?: MetaSessionLiveTurn;
}

/** Live warm-capacity snapshot for the shared metasession pool. */
export interface MetaPoolStat {
  waitingForCapacity?: boolean;
  size: number;
  /** Telemetry-suggested warm size from observed peak concurrency. */
  suggestedSize: number;
  live: number;
  idle: number;
  busy: number;
  ready: boolean;
  /** Cumulative warm turns served since start — climbs as the IDE uses the pool. */
  served: number;
  /** Per-session live status, ordered by creation. */
  sessions: MetaSessionInfo[];
  /** The latest failed boot since the last successful one, if any. */
  bootFailure?: { sessionId: string; message: string; at: number; consecutive: number; retryInMs: number };
  /** The most recent running session the pool had to replace, and why. */
  lastRetirement?: { sessionId: string; reason: string; at: number };
  /** Bumped by every restart; recovery uses it to ignore replaced sessions. */
  generation?: number;
  /** New work waits while recovery verifies sessions. */
  held?: boolean;
  /** Failing sessions are not replaced before this epoch ms (backoff). */
  replaceHoldUntil?: number;
  /** Requests waiting for a free session right now. */
  waiting?: number;
  /** `ide` = reserved for IDE background jobs; `agent` = the configurable agent pool. */
  lane?: 'ide' | 'agent';
  /** Present while resources keep the pool below its target, with what to do about it. */
  capacityLimit?: { kind: 'memory' | 'process-limit' | 'cpu'; reason: string; actions: string[]; since: number };
}

/** Aggregate warm metasession pool status for the Settings page. */
export interface MetaPoolsStatus {
  availability?: {
    state: 'disabled' | 'unavailable' | 'starting' | 'running' | 'failed';
    providerId: string;
    message: string;
    selectionRequired?: true;
  };
  history?: {
    error: string | null;
    samples: { at: number; provider: string; model: string | null; busy: number | null; idle: number | null; warming: number | null; processes: number | null; queued: number | null }[];
  };
  processAdmission?: {
    processes: number;
    warmProcesses: number;
    queued: number;
    closed: boolean;
    maxProcesses: number;
    maxWarmProcesses: number;
    maxQueued: number;
  };
  enabled: boolean;
  /** Model powering warm sessions, when known. */
  model?: string;
  /** The agent pool (its size is a ceiling); absent when warm sessions are disabled. */
  pool?: MetaPoolStat;
  /** Sessions reserved for IDE background jobs; absent when there is no reserve. */
  reserved?: Omit<MetaPoolStat, 'suggestedSize'>;
  /** CLI processes outside the warm pools. */
  otherCli?: { interactive: number; headless: number };
  /** Self-healing state; absent until the warm pool has started. */
  health?: MetaHealth;
}

export type MetaHealthState = 'healthy' | 'recovering' | 'needs-action' | 'degraded';
export type MetaRecoveryAction = 'sign-in-github' | 'open-cli-login' | 'retry' | 'restart';
export type MetaCredentialSource = 'ide-token' | 'provider-default';
export type MetaFailureKind = 'auth' | 'access' | 'quota' | 'model' | 'network' | 'timeout' | 'process' | 'unknown';

export interface MetaRecoveryAttempt {
  source: MetaCredentialSource;
  at: number;
  ok: boolean;
  kind?: MetaFailureKind;
  summary?: string;
}

export interface MetaIncident {
  id: string;
  kind: MetaFailureKind;
  summary: string;
  trigger: 'auto' | 'manual' | 'credential-change' | 'scheduled';
  openedAt: number;
  resolvedAt?: number;
  resolution?: string;
  attempts: MetaRecoveryAttempt[];
}

/** How the metasession pool is doing and what (if anything) the user should do. */
export interface MetaHealth {
  state: MetaHealthState;
  since: number;
  message: string;
  actions: MetaRecoveryAction[];
  activeSource: MetaCredentialSource;
  pinnedSource: 'auto' | MetaCredentialSource;
  rememberedSource: MetaCredentialSource | null;
  lastFailure?: { kind: MetaFailureKind; summary: string; at: number };
  lastSuccessAt?: number;
  incident?: MetaIncident;
  incidents: MetaIncident[];
}

export interface MetaServiceUsage {
  service: string;
  turns: number;
  failed: number;
  running: number;
  warm: number;
  cold: number;
  inputTokens: number;
  outputTokens: number;
  credits: number;
  avgDurationMs: number | null;
}

/** Metasession usage grouped by IDE service over a window. */
export interface MetaUsageSummary {
  hours: number;
  services: MetaServiceUsage[];
  totals: Omit<MetaServiceUsage, 'service' | 'avgDurationMs'>;
}

/** Runtime meta AI provider/model powering new metasessions (status bar). */
export interface MetaSettings {
  providerId: string;
  model: string;
  /**
   * True when warm ACP pools are on. Choosing a specific model routes new
   * metasessions to the cold path so the chosen model is honored.
   */
  warmPoolEnabled: boolean;
}

export interface CreateFeatureInput {
  name: string;
  description: string;
  repoId?: string | null;
  /** When set, nest the feature under this parent feature. */
  parentFeatureId?: string | null;
  /** When set, create the feature inside this subcategory group. */
  parentGroupId?: string | null;
}

export interface StartSessionInput {
  providerId?: string;
  model?: string;
  prompt: string;
  kind?: SessionKind;
}

export interface StartTerminalSessionInput {
  providerId?: string;
  githubAccount?: string;
  model?: string;
  kind?: SessionKind;
  /** Optional task prompt auto-sent when the terminal is first opened. */
  prompt?: string;
}

export type SkillKind = 'instruction' | 'task-plan';
export type SkillScope = 'feature' | 'session';
export type SkillRecommendedScope = 'feature' | 'session' | 'any';

export interface Skill {
  id: string;
  name: string;
  kind: SkillKind;
  instructions: string;
  /** Reaction injected when the skill is removed from a live session. */
  removalInstructions: string;
  /** Soft hint about where the skill is most useful (feature/session/any). */
  recommendedScope: SkillRecommendedScope;
  createdAt: string;
}

export interface SkillAttachment {
  id: string;
  skillId: string;
  scope: SkillScope;
  targetId: string;
  createdAt: string;
}

export interface TaggedSkill extends Skill {
  attachmentId: string;
}

/** One editable prompt/setting an agent exposes, backed by a config field. */
export interface AgentPromptField {
  namespace: string;
  key: string;
  label: string;
  description: string;
  placeholders?: string[];
  /** Optional top-level category for grouping in the agent settings tree. */
  group?: string;
  /** Optional second-level group (e.g. a review perspective) within `group`. */
  subgroup?: string;
}

/** Static identity and rules of an attachable feature agent (Review Board, …). */
export interface AgentManifest {
  id: string;
  title: string;
  description: string;
  icon: string;
  allowMultiplePerFeature: boolean;
  prerequisiteLabel: string;
  usageLabel: string;
  promptFields: AgentPromptField[];
}

/** Rolled-up usage for a single agent across all of its runs. */
export interface AgentUsageSummary {
  totalCredits: number | null;
  runs: number;
  averageCredits: number | null;
}

/** A persisted link attaching an agent to a feature. */
export interface AgentAttachment {
  id: string;
  agentId: string;
  featureId: string;
  createdAt: string;
}

/** A catalog entry in the Agents management view. */
export interface AgentCatalogItem {
  manifest: AgentManifest;
  usage: AgentUsageSummary;
  attachmentCount: number;
}

/** An attached agent enriched with its manifest, for rendering on a feature. */
export interface AttachedAgent {
  attachment: AgentAttachment;
  manifest: AgentManifest;
}

/** An agent offered for attachment to a feature, with its eligibility. */
export interface AvailableAgent {
  manifest: AgentManifest;
  attachable: boolean;
  reason?: string;
}

export interface CreateSkillInput {
  name: string;
  kind: SkillKind;
  instructions: string;
  removalInstructions?: string;
  recommendedScope?: SkillRecommendedScope;
}

export interface UpdateSkillInput {
  name: string;
  instructions: string;
  removalInstructions?: string;
  recommendedScope?: SkillRecommendedScope;
}

export interface SkillExport {
  schemaVersion: number;
  name: string;
  kind: SkillKind;
  instructions: string;
  removalInstructions: string;
  recommendedScope: SkillRecommendedScope;
}

export type FeatureTaskStatus = 'pending' | 'done';

export interface FeatureTask {
  id: string;
  featureId: string;
  title: string;
  detail: string;
  status: FeatureTaskStatus;
  position: number;
  createdAt: string;
}

export interface AddFeatureTaskInput {
  title: string;
  detail?: string;
}

// --- Planner ----------------------------------------------------------------

/** Priority buckets, highest (`p0`) to lowest (`p3`). */
export type PlannerPriority = 'p0' | 'p1' | 'p2' | 'p3';

/** Whether a planner task is still open or checked off. */
export type PlannerTaskStatus = 'open' | 'done';

/** A generic work item (`task`) or a pull-request item (`pr`). */
export type PlannerTaskKind = 'task' | 'pr';

/** What a planner task was launched into, so it can be re-opened later. */
export type PlannerLaunchKind = 'session' | 'agent' | 'review';

/** A standalone, dated checklist task in the Planner. */
export interface PlannerTask {
  automaticallyTracked?: boolean;
  id: string;
  title: string;
  notes: string;
  priority: PlannerPriority;
  status: PlannerTaskStatus;
  kind: PlannerTaskKind;
  prUrl: string;
  /** `YYYY-MM-DD` calendar day; freely editable, including past dates. */
  date: string;
  /** Repository the task's launches target; `null` when none was chosen. */
  repoId: string | null;
  /** What the task was launched into, or `null` if it hasn't been launched. */
  launchKind: PlannerLaunchKind | null;
  /** The workspace feature created for the launch, if any. */
  featureId: string | null;
  /** The session created for a `session` launch, if any. */
  sessionId: string | null;
  /** Editable display name of the launched session/feature. */
  launchLabel: string | null;
  /**
   * `YYYY-MM-DD` the task was deferred to the backlog, or `null` when active.
   * Backlogged tasks are hidden from the day view until restored.
   */
  backloggedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreatePlannerTaskInput {
  title: string;
  notes?: string;
  priority?: PlannerPriority;
  kind?: PlannerTaskKind;
  prUrl?: string;
  date?: string;
  repoId?: string | null;
}

export interface UpdatePlannerTaskInput {
  title?: string;
  notes?: string;
  priority?: PlannerPriority;
  kind?: PlannerTaskKind;
  prUrl?: string;
  date?: string;
  status?: PlannerTaskStatus;
  repoId?: string | null;
  launchKind?: PlannerLaunchKind | null;
  featureId?: string | null;
  sessionId?: string | null;
  launchLabel?: string | null;
  backloggedAt?: string | null;
}

/** The scope a planner AI summary covers. */
export type PlannerSummaryScope = 'day' | 'month' | 'year';

/** An AI-generated summary of the planner tasks in a scope. */
export interface PlannerSummaryResult {
  scope: PlannerSummaryScope;
  date: string;
  range: string;
  content: string;
  taskCount: number;
  createdAt: string;
}

export type AutomationMode = 'short' | 'long';

export type AutomationStatus =
  | 'active'
  | 'paused'
  | 'needs-auth'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type AutomationCheckType = 'shell' | 'http' | 'ai' | 'ci-pipeline';

export type AutomationActionType =
  | 'metasession'
  | 'subagent'
  | 'report'
  | 'command';

export interface AutomationOrigin {
  sessionId: string | null;
  featureId: string | null;
}

export interface AutomationPlannedStep {
  id: string;
  label: string;
  status: 'pending' | 'active' | 'done' | 'skipped';
  detail: string | null;
}

export interface AutomationRun {
  id: string;
  automationId: string;
  source: 'scheduled' | 'manual';
  phase:
    | 'queued'
    | 'checking'
    | 'acting'
    | 'finished'
    | 'cancelled'
    | 'interrupted'
    | 'uncertain';
  scheduledForAt: string | null;
  occurrenceKey: string | null;
  dedupeKey: string | null;
  startedAt: string;
  dispatchedAt: string | null;
  endedAt: string | null;
  triggered: boolean;
  status: 'ok' | 'failed' | 'skipped';
  detail: string | null;
  sessionId: string | null;
  report?: string | null;
  /** Tail (≤8000 chars, may start with "…") of the check's captured output. */
  output?: string | null;
}

export interface AutomationUncertainty {
  summary: string;
  unresolvedRunIds: string[];
}

export interface Automation {
  id: string;
  name: string;
  mode: AutomationMode;
  status: AutomationStatus;
  origin: AutomationOrigin;
  check: { type: AutomationCheckType } & Record<string, unknown>;
  condition: { type: string } & Record<string, unknown>;
  action: { type: AutomationActionType } & Record<string, unknown>;
  intervalMs: number;
  maxRuns: number | null;
  runCount: number;
  progress: string | null;
  plannedSteps: AutomationPlannedStep[];
  lastOccurrenceKey: string | null;
  createdAt: string;
  updatedAt: string;
  lastCheckedAt: string | null;
  nextRunAt: string | null;
  failure: string | null;
  uncertainty?: AutomationUncertainty | null;
}

export interface Subagent {
  id: string;
  automationId: string | null;
  origin: AutomationOrigin;
  task: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  progress: string | null;
  result: string | null;
  sessionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationDetail {
  automation: Automation | null;
  runs: AutomationRun[];
  subagents: Subagent[];
}

export interface CreateAutomationInput {
  name: string;
  mode: AutomationMode;
  check: { type: AutomationCheckType } & Record<string, unknown>;
  condition: { type: string } & Record<string, unknown>;
  action: { type: AutomationActionType } & Record<string, unknown>;
  intervalMs?: number;
  maxRuns?: number | null;
  origin?: AutomationOrigin;
}

export interface RunAutomationInput {
  uncertaintyAcknowledgement?: {
    snapshotRunIds: string[];
    targetRunIds: string[];
  } | null;
}
export type SkillOrigin = 'repository' | 'ide' | 'cli' | 'unknown';
export interface SkillUsageRow {
  identity: string;
  name: string;
  source: SkillOrigin;
  kind: 'invocation' | 'context-prepared' | 'context-injected';
  provider: string;
  repoId: string | null;
  repoName: string | null;
  uses: number;
  sessions: number;
  inputTokens: number | null;
  outputTokens: number | null;
  nanoAiu: number | null;
  reportedInput: number;
  reportedOutput: number;
  reportedAic: number;
  lastUsedAt: string;
}
export interface SkillUsageSnapshot {
  rows: SkillUsageRow[];
  limited: boolean;
  maxEvents: number;
}
