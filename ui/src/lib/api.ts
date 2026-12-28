import type { AppResourceSnapshot, ResourceCleanup } from '../features/resources/resource-types.js';
import type { BackgroundJob, BackgroundJobsSnapshot } from '../features/settings/background-job-types.js';
import type { ActiveSessionsSnapshot, ActiveSessionDebug } from '../features/active-sessions/active-session-types.js';
import type { PromptUsageSnapshot } from '../features/usage/prompt-usage.js';
import { TEXT_PASTE_TIMEOUT_MS, type TextAttachmentsSnapshot } from './terminal-paste.js';
import type { IdeCapabilityList, IdeCommandOutcome, StartupAnswer } from './ide-commands.js';
import { createRequestLane, type RequestLane } from './request-lane.js';
import { MAX_PARALLEL_META_TURNS, MAX_PARALLEL_READS, MAX_PARALLEL_SLOW_READS } from './meta-concurrency.js';
import type {
  PlannerWorkProvenance,
  PlannerTrackingStatus,
  MeetingGranularity,
  MeetingStats,
  MeetingView,
  MeetingsStatus,
  ConfigResponse,
  CommandCatalogEntry,
  ConfigUpdateResult,
  AgentCatalogItem,
  AgentAttachment,
  AttachedAgent,
  AvailableAgent,
  MetaPoolsStatus,
  MetaSettings,
  MetaModelOption,
  CreateFeatureInput,
  CreateGroupInput,
  CreateSkillInput,
  AddFeatureTaskInput,
  CreatePlannerTaskInput,
  UpdatePlannerTaskInput,
  PlannerSummaryResult,
  PlannerSummaryScope,
  PlannerTask,
  AgencyStatus,
  SystemHealthReport,
  ProviderBootstrapInfo,
  AzureDevOpsStatus,
  DeviceCodeStart,
  DevicePollResult,
  Feature,
  FeatureSummary,
  FeatureTask,
  FeatureUsage,
  UsageSummary,
  FeatureWorkSummary,
  GithubStatus,
  GithubAccount,
  IdeUsage,
  IdeActivityFeed,
  ActivityUsage,
  UsageGranularity,
  UsageRollup,
  SkillUsageSnapshot,
  PlanUsageState,
  ImportableSession,
  ImportSessionInput,
  ModelInfo,
  MoveFeatureInput,
  MoveNodeInput,
  FeatureEnvironment,
  McpApplyResult,
  McpAuthenticationJob,
  McpCommandOptionsInfo,
  McpProviderInfo,
  McpServerEntry,
  McpServerInput,
  McpServerStatus,
  ProviderInfo,
  ProviderAutomationReadiness,
  ProviderFeature,
  ProviderMcpConfig,
  Repository,
  RepositoryContext,
  RepoInsights,
  RepoInsightsStreamEvent,
  RepoDefinitionContent,
  RemoteRepo,
  RemotePullRequest,
  PullFilter,
  RemoteWorkItem,
  RemoteIssue,
  IssueFilter,
  WorkItemFilter,
  PrReview,
  PrReviewStepKey,
  PrReviewChatMessage,
  PrReviewChatReply,
  PrReviewFileContent,
  ChangeGraphCategory,
  PrComment,
  PrCommentThread,
  PrCommentThreadStatus,
  PrReactionContent,
  PrApprovalResult,
  PrDescriptionExportResult,
  ReviewBoard,
  ReviewRepositorySkills,
  ReviewOptions,
  ReviewImportOptions,
  ReviewFindingMutation,
  ReviewDiscussion,
  ReviewPublication,
  ReviewBoardChatMessage,
  RefineChatMessage,
  BugBashRefineResult,
  NewTaskRefineResult,
  NewTaskClarifyResult,
  NewTaskLivePlan,
  ReviewBoardChatReply,
  ReviewBoardChatContext,
  PerspectiveAnalysis,
  ReviewBoardPerspectiveEvent,
  NewTaskRun,
  NewTaskImplementEvent,
  NewTaskFileDiff,
  BugBashRun,
  BugBashInputs,
  BugBashStreamEvent,
  ManagedWorktree,
  FeatureDeletionWorktree,
  AddPrCommentInput,
  AddRepositoryInput,
  RepoCloneJob,
  MetaCredentialSource,
  MetaUsageSummary,
  Session,
  SessionPrompt,
  SessionFile,
  WorkingActionResult,
  PreviewFileContent,
  SessionFileList,
  PreviewFileDiff,
  PullRequestPreview,
  SessionChangeExplanation,
  SessionChangeGraph,
  SessionCodeGraph,
  SessionImpactExplanation,
  WorkingChangeAction,
  WorkingChanges,
  WorkingFileDiff,
  WorkingUndoEntry,
  ContextScope,
  SharedContextDoc,
  Skill,
  SkillAttachment,
  SkillExport,
  SkillScope,
  StartSessionInput,
  StartTerminalSessionInput,
  TaggedSkill,
  TreeGroup,
  UpdateSkillInput,
  UsageTotals,
  StoredUsage,
  WorkspaceStats,
  Automation,
  AutomationDetail,
  Subagent,
  CreateAutomationInput,
  RunAutomationInput,
  HealthStatus,
} from './types.js';
import type {
  MetaOperation, MetaOperationPage, MetaOperationsQuery,
} from '../features/meta-operations/meta-operation-types.js';
import {
  validateMetaOperationPage,
  validateMetaPoolsStatus,
} from './response-contract.js';

/** Injectable fetch so the client is unit-testable without a real network. */
export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

interface ApiClientOptions {
  baseUrl?: string;
  fetchImpl?: FetchLike;
  /** Timeout (ms) applied to idempotent GET reads. Defaults to 20s. */
  getTimeoutMs?: number;
}

export interface ProviderSelectionInfo extends Omit<ProviderBootstrapInfo, 'providers'> {
  selectionRequired?: boolean;
  revision?: number;
  remember?: boolean;
  internalAgencyEnabled?: boolean;
  blockers?: Array<{ kind: string; id: string; label: string }>;
  providers: Array<{
    id: string;
    installed: boolean;
    label?: string;
    installCommand?: string;
    installAvailable?: boolean;
    configNamespace?: string;
    automation?: ProviderAutomationReadiness;
    features?: ProviderFeature[];
  }>;
}

export class ApiError extends Error {
  readonly status: number;
  /** Machine-readable reason from the backend (e.g. `operation_pending`), when it sent one. */
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    if (code !== undefined) this.code = code;
  }
}

/** `ApiError.code` of a client-side timeout. */
const REQUEST_TIMEOUT_CODE = 'request_timeout';

/** Header carrying a client operation key that makes a create safe to retry. */
const OPERATION_KEY_HEADER = 'Idempotency-Key';

/** Optional per-call options for creates that support durable operation keys. */
export interface OperationOptions {
  operationKey?: string;
}

/** Rows per usage-event page; the backend clamps larger limits to its max. */
export const USAGE_EVENTS_PAGE_SIZE = 1000;

/**
 * Follows the keyset cursor of a paged usage-events endpoint until a short page,
 * so the breakdown still sums every turn while each request stays bounded.
 */
async function readUsagePages(
  read: (path: string) => Promise<StoredUsage[]>,
  path: string,
): Promise<StoredUsage[]> {
  const events: StoredUsage[] = [];
  let cursor = '';
  for (;;) {
    const page = await read(`${path}?limit=${USAGE_EVENTS_PAGE_SIZE}${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
    events.push(...page);
    if (page.length < USAGE_EVENTS_PAGE_SIZE) return events;
    const last = page[page.length - 1];
    cursor = JSON.stringify([last.startedAt, last.sessionId, last.turnIndex]);
  }
}

/**
 * Reads whose backend handler waits on subprocesses, network or repository-wide
 * work (CLI discovery, aggregated health probes, gh/GCM auth status, MCP server
 * inspection, git status/preview of a worktree, metasession usage and repo
 * insights). They run in the slow read lane so a burst of them cannot hold the
 * interactive read lane.
 */
const SLOW_READ_PATHS: readonly RegExp[] = [
  /^\/providers\/bootstrap(?:\?|$)/,
  /^\/agency\/status(?:\?|$)/,
  /^\/system-health(?:\?|$)/,
  /^\/github\/(?:status|accounts)(?:\?|$)/,
  /^\/azure-devops\/(?:status|avatar)(?:\?|$)/,
  /^\/mcp\/providers\/[^/]+\/servers\/[^/]+\/(?:status|tools)(?:\/[^/?]+)?(?:\?|$)/,
  /^\/sessions\/[^/]+\/changes(?:\/preview)?(?:\?|$)/,
  /^\/meta\/pools\/usage(?:\?|$)/,
  /^\/repos\/[^/]+\/insights(?:\?|$)/,
];

export function isSlowRead(path: string): boolean {
  return SLOW_READ_PATHS.some((pattern) => pattern.test(path));
}

/** Typed client for the AI Project Studio backend API. */
export function createApiClient(options: ApiClientOptions = {}) {
  const baseUrl = options.baseUrl ?? '/api';
  const doFetch = options.fetchImpl ?? ((input, init) => fetch(input, init));

  async function errorInfo(
    response: Response,
    path: string,
  ): Promise<{ message: string; code?: string }> {
    try {
      const body = (await response.json()) as {
        error?: { message?: unknown; code?: unknown };
      };
      const message = body?.error?.message;
      if (typeof message === 'string' && message.trim().length > 0) {
        const code = body.error?.code;
        return typeof code === 'string' ? { message, code } : { message };
      }
    } catch {
      // Non-JSON or empty error body; fall back to a generic message below.
    }
    return { message: `Request failed: ${path}` };
  }

  async function errorMessage(
    response: Response,
    path: string,
  ): Promise<string> {
    return (await errorInfo(response, path)).message;
  }

  /**
   * Read a New Task NDJSON stream, delivering each event to `onEvent`. Shared by
   * the plan and implement passes — both stream {activity|done|failed} lines
   * over a single long-lived socket.
   */
  async function streamNewTaskEvents(
    response: Response,
    path: string,
    onEvent: (event: NewTaskImplementEvent) => void,
  ): Promise<void> {
    if (!response.ok) {
      throw new ApiError(response.status, await errorMessage(response, path));
    }
    if (!response.body) {
      throw new ApiError(
        0,
        `Request failed: ${path} returned no stream. The backend may be starting up — please retry.`,
      );
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const flush = (chunk: string): void => {
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line.length > 0) {
          onEvent(JSON.parse(line) as NewTaskImplementEvent);
        }
        newline = buffer.indexOf('\n');
      }
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      flush(decoder.decode(value, { stream: true }));
    }
    const tail = buffer.trim();
    if (tail.length > 0) {
      onEvent(JSON.parse(tail) as NewTaskImplementEvent);
    }
  }

  /** Read a Review Board NDJSON stream (start or reattach), delivering each event to `onEvent`. */
  async function streamReviewBoardEvents(
    response: Response,
    path: string,
    onEvent: (event: ReviewBoardPerspectiveEvent) => void,
  ): Promise<void> {
    if (!response.ok) {
      throw new ApiError(response.status, await errorMessage(response, path));
    }
    if (!response.body) {
      throw new ApiError(
        0,
        `Request failed: ${path} returned no stream. The backend may be starting up — please retry.`,
      );
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const flush = (chunk: string): void => {
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line.length > 0) {
          onEvent(JSON.parse(line) as ReviewBoardPerspectiveEvent);
        }
        newline = buffer.indexOf('\n');
      }
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      flush(decoder.decode(value, { stream: true }));
    }
    const tail = buffer.trim();
    if (tail.length > 0) {
      onEvent(JSON.parse(tail) as ReviewBoardPerspectiveEvent);
    }
  }

  /**
   * Read a Bug Bash NDJSON stream, delivering each event to `onEvent`. Shared by
   * the generate and run passes, which both stream {activity|agent|done|failed|
   * cancelled} lines over a single long-lived socket.
   */
  async function streamBugBashEvents(
    response: Response,
    path: string,
    onEvent: (event: BugBashStreamEvent) => void,
  ): Promise<void> {
    if (!response.ok) {
      throw new ApiError(response.status, await errorMessage(response, path));
    }
    if (!response.body) {
      throw new ApiError(
        0,
        `Request failed: ${path} returned no stream. The backend may be starting up — please retry.`,
      );
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const flush = (chunk: string): void => {
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line.length > 0) {
          onEvent(JSON.parse(line) as BugBashStreamEvent);
        }
        newline = buffer.indexOf('\n');
      }
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      flush(decoder.decode(value, { stream: true }));
    }
    const tail = buffer.trim();
    if (tail.length > 0) {
      onEvent(JSON.parse(tail) as BugBashStreamEvent);
    }
  }

  // Guard idempotent reads with a client-side timeout so a hung request (a
  // momentarily unresponsive backend, a dropped socket) surfaces as a
  // recoverable error instead of leaving the UI stuck on an infinite spinner.
  // Only GETs are bounded — mutations and AI turns (POST/PUT) can legitimately
  // run long, so they are never aborted here.
  const GET_TIMEOUT_MS = options.getTimeoutMs ?? 20_000;
  const longLane = createRequestLane(MAX_PARALLEL_META_TURNS);
  const readLane = createRequestLane(MAX_PARALLEL_READS);
  const slowReadLane = createRequestLane(MAX_PARALLEL_SLOW_READS);
  const inspectionBudgets = new Map<string, number>();
  async function getMcpServers(providerId: string): Promise<ProviderMcpConfig> {
    const config = await request<ProviderMcpConfig>(
      `/mcp/providers/${encodeURIComponent(providerId)}/servers`,
    );
    const budget = config.inspectionTimeoutMs;
    if (typeof budget === 'number' && Number.isFinite(budget) && budget > 0) {
      inspectionBudgets.set(providerId, budget);
    } else {
      inspectionBudgets.delete(providerId);
    }
    return config;
  }

  // Identical plain reads issued while one is already in flight share its
  // result: several views (and the window-focus refreshes) ask for the same
  // status at once, and each duplicate otherwise held one of the browser's six
  // connections to the backend. Reads with a signal or headers are never shared.
  const inflightReads = new Map<string, Promise<unknown>>();
  function request<T>(
    path: string,
    init?: RequestInit,
    validate?: (body: unknown) => string | null,
    timeoutMs?: number,
  ): Promise<T> {
    // A write makes every earlier in-flight read stale; later reads must not join them.
    if ((init?.method ?? 'GET').toUpperCase() !== 'GET') inflightReads.clear();
    if (init !== undefined) return requestWithRetry<T>(path, init, validate, timeoutMs);
    const key = `${timeoutMs ?? ''} ${path}`;
    const existing = inflightReads.get(key);
    if (existing) return existing as Promise<T>;
    const pending = requestWithRetry<T>(path, undefined, validate, timeoutMs)
      .finally(() => inflightReads.delete(key));
    inflightReads.set(key, pending);
    return pending;
  }

  async function requestWithRetry<T>(
    path: string,
    init?: RequestInit,
    validate?: (body: unknown) => string | null,
    timeoutMs?: number,
  ): Promise<T> {
    try {
      return await dispatch<T>(path, init, validate, timeoutMs);
    } catch (error) {
      // A read that timed out most often waited for a browser connection held by
      // other work. Ordinary reads are idempotent, so retry once before reporting
      // it; reads with their own budget (e.g. MCP inspection launching a server) do not.
      const read = (init?.method ?? 'GET').toUpperCase() === 'GET' && timeoutMs === undefined;
      if (!read || !(error instanceof ApiError) || error.code !== REQUEST_TIMEOUT_CODE || init?.signal?.aborted) throw error;
      return dispatch<T>(path, init, validate, timeoutMs);
    }
  }

  // Reads wait in the client read lane before they are sent, so their timeout
  // measures the backend, not the wait for one of the browser's connections.
  function dispatch<T>(
    path: string,
    init?: RequestInit,
    validate?: (body: unknown) => string | null,
    timeoutMs?: number,
  ): Promise<T> {
    if ((init?.method ?? 'GET').toUpperCase() !== 'GET') return requestOnce<T>(path, init, validate, timeoutMs);
    const lane = isSlowRead(path) ? slowReadLane : readLane;
    return lane.run(() => requestOnce<T>(path, init, validate, timeoutMs), init?.signal ?? undefined);
  }

  async function requestOnce<T>(
    path: string,
    init?: RequestInit,
    validate?: (body: unknown) => string | null,
    // Per-call override for the bounded-GET timeout. A few idempotent reads
    // legitimately spawn slow subprocesses on the backend (MCP tool discovery
    // launches and tears down a server process), so they need more headroom
    // than the generic GET guard without relaxing it for every other read.
    timeoutMs?: number,
  ): Promise<T> {
    const method = (init?.method ?? 'GET').toUpperCase();
    const bounded = method === 'GET' || timeoutMs !== undefined;
    const controller = bounded ? new AbortController() : undefined;
    const timer = controller
      ? setTimeout(() => controller.abort(), timeoutMs ?? GET_TIMEOUT_MS)
      : undefined;
    const timedOut = () =>
      new ApiError(
        0,
        `Request timed out: ${path}. The backend may be busy — please retry.`,
        REQUEST_TIMEOUT_CODE,
      );
    try {
      let response: Response;
      try {
        response = await doFetch(`${baseUrl}${path}`, {
          ...init,
          ...(controller ? { signal: init?.signal
            ? AbortSignal.any([controller.signal, init.signal])
            : controller.signal } : {}),
        });
      } catch (error) {
        if (controller?.signal.aborted) {
          throw timedOut();
        }
        throw error;
      }
      if (!response.ok) {
        const failure = await errorInfo(response, path);
        throw new ApiError(response.status, failure.message, failure.code);
      }
      // The body is read inside the timeout as well. Clearing the timer once
      // the headers arrived left a backend that died mid-response able to hang
      // this read forever, which is what stranded views on their skeletons
      // with no error and no way to retry.
      let body: unknown;
      try {
        body = await response.json();
      } catch (error) {
        if (controller?.signal.aborted) {
          throw timedOut();
        }
        // A 200 that is not JSON is almost always something other than our
        // backend answering (a proxy page, a partly started shell).
        throw new ApiError(
          0,
          `Request failed: ${path} did not return JSON. The backend may be starting up — please retry.`,
        );
      }
      if (validate) {
        const problem = validate(body);
        if (problem) {
          throw new ApiError(0, problem);
        }
      }
      return body as T;
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  function jsonBody(body: unknown, operationKey?: string): RequestInit {
    return {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(operationKey === undefined ? {} : { [OPERATION_KEY_HEADER]: operationKey }),
      },
      body: JSON.stringify(body),
    };
  }

  function workItemFilterQuery(filter?: WorkItemFilter): string {
    if (!filter) {
      return '';
    }
    const params = new URLSearchParams();
    params.set('assignedTo', filter.assignedTo);
    for (const [key, value] of [
      ['state', filter.state],
      ['area', filter.area],
      ['iteration', filter.iteration],
      ['tag', filter.tag],
    ] as const) {
      const trimmed = value.trim();
      if (trimmed) {
        params.set(key, trimmed);
      }
    }
    return `?${params.toString()}`;
  }

  function putBody(body: unknown): RequestInit {
    return {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    };
  }

  function del(): RequestInit {
    return { method: 'DELETE' };
  }

  const client = {
    listMetaOperations: (query: MetaOperationsQuery = {}) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(query)) {
        if (value != null) params.set(key, String(value));
      }
      const suffix = params.toString();
      return request<MetaOperationPage>(
        `/meta/operations${suffix ? `?${suffix}` : ''}`,
        undefined,
        validateMetaOperationPage,
      );
    },
    getMetaOperation: (operationId: string) =>
      request<MetaOperation>(`/meta/operations/${encodeURIComponent(operationId)}`),
    getPromptUsage: (query: { from: string; to: string; promptRef?: string }, signal?: AbortSignal) =>
      request<PromptUsageSnapshot>(`/prompt-usage?${new URLSearchParams(query)}`, { signal }),
    getMcpHistory: (query: { provider: string; server: string; scope: 'feature' | 'internal'; from: string; to: string; featureId?: string }) =>
      request<{ items: { callId: string; tool: string; at: string; durationMs: number | null; outcome?: 'succeeded' | 'failed' | 'unknown' }[]; limited: boolean }>(
        `/mcp-usage/history?${new URLSearchParams(query)}`),
    checkHealth: () => request<HealthStatus>('/health'),
    getActiveSessions: (options?: { signal?: AbortSignal }) =>
      request<ActiveSessionsSnapshot>('/active-sessions', options),
    getActiveSessionDebug: (id: string, options?: { signal?: AbortSignal }) =>
      request<ActiveSessionDebug>(`/active-sessions/${encodeURIComponent(id)}/debug`, options),
    getAppResources: () => request<AppResourceSnapshot>('/resources'),
    getBackgroundJobs: (signal?: AbortSignal) => request<BackgroundJobsSnapshot>('/background-jobs', { signal }),
    backgroundJobAction: (id: string, action: BackgroundJob['actions'][number]) =>
      request<BackgroundJobsSnapshot>(`/background-jobs/${encodeURIComponent(id)}`, jsonBody({ action })),
    refreshResourceStorage: () => request<AppResourceSnapshot>('/resources/storage/refresh', jsonBody({})),
    cleanResourceStorage: (category: 'logs' | 'cache') =>
      request<ResourceCleanup>('/resources/cleanup', jsonBody({ category })),
    listRepos: () => request<Repository[]>('/repos'),
    addRepo: (input: AddRepositoryInput) =>
      request<Repository>('/repos', jsonBody(input)),
    startRepoClone: (input: Omit<AddRepositoryInput, 'mode'>) =>
      request<RepoCloneJob>('/repos/clone-jobs', jsonBody(input)),
    getRepoCloneJob: (id: string) =>
      request<RepoCloneJob>(`/repos/clone-jobs/${encodeURIComponent(id)}`),
    deleteRepo: (id: string) =>
      request<{ id: string }>(`/repos/${id}`, del()),
    getRepositoryContext: (id: string) =>
      request<RepositoryContext>(`/repos/${id}/context`),
    refreshRepositoryContext: (id: string) =>
      request<RepositoryContext>(
        `/repos/${id}/context/refresh`,
        jsonBody({}),
      ),
    getRepoInsights: (id: string, refresh = false) =>
      request<RepoInsights>(
        `/repos/${id}/insights${refresh ? '?refresh=true' : ''}`,
      ),
    // Server-side fan-out: one long-lived POST whose body streams newline-
    // delimited JSON RepoInsightsStreamEvents. Each of the four sections is
    // analysed by its own warm metasession in parallel (bounded by the pool),
    // so the page fills progressively over a single socket and never hits the
    // GET timeout on a large repository. Events are delivered to `onEvent` as
    // they arrive; resolves when the stream ends (or the signal aborts).
    analyzeRepoInsights: async (
      id: string,
      onEvent: (event: RepoInsightsStreamEvent) => void,
      signal?: AbortSignal,
    ): Promise<void> => {
      const path = `/repos/${id}/insights/analyze`;
      const response = await doFetch(`${baseUrl}${path}`, {
        ...jsonBody({}),
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) {
        throw new ApiError(response.status, await errorMessage(response, path));
      }
      if (!response.body) {
        throw new ApiError(
          0,
          `Request failed: ${path} returned no stream. The backend may be starting up — please retry.`,
        );
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const flush = (chunk: string): void => {
        buffer += chunk;
        let newline = buffer.indexOf('\n');
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line.length > 0) {
            onEvent(JSON.parse(line) as RepoInsightsStreamEvent);
          }
          newline = buffer.indexOf('\n');
        }
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        flush(decoder.decode(value, { stream: true }));
      }
      const tail = buffer.trim();
      if (tail.length > 0) {
        onEvent(JSON.parse(tail) as RepoInsightsStreamEvent);
      }
    },
    getRepoDefinition: (id: string, path: string) =>
      request<RepoDefinitionContent>(
        `/repos/${id}/insights/file?path=${encodeURIComponent(path)}`,
      ),
    listGithubRepos: () =>
      request<RemoteRepo[]>('/providers/github/repos'),
    listAzureRepos: (org: string) =>
      request<RemoteRepo[]>(
        `/providers/azure-devops/repos?org=${encodeURIComponent(org)}`,
      ),
    listRepoPulls: (repoId: string, filter: PullFilter = 'all') =>
      request<RemotePullRequest[]>(
        `/repos/${repoId}/pulls?filter=${filter}`,
      ),
    listRepoWorkItems: (repoId: string, filter?: WorkItemFilter) =>
      request<RemoteWorkItem[]>(
        `/repos/${repoId}/work-items${workItemFilterQuery(filter)}`,
      ),
    listRepoWorkItemComments: (repoId: string, workItemId: number) =>
      request<string[]>(`/repos/${repoId}/work-items/${workItemId}/comments`),
    listRepoIssues: (repoId: string, filter: IssueFilter = 'all') =>
      request<RemoteIssue[]>(`/repos/${repoId}/issues?filter=${filter}`),
    createPrFeature: (
      repoId: string,
      number: number,
      parentFeatureId?: string | null,
      parentGroupId?: string | null,
      importOptions?: ReviewImportOptions,
    ) =>
      request<Feature>(
        `/repos/${repoId}/pulls`,
        jsonBody({
          number,
          parentFeatureId: parentFeatureId ?? null,
          parentGroupId: parentGroupId ?? null,
          ...importOptions,
        }),
      ),
    // Streamed variant of createPrFeature: one long-lived POST whose body is
    // newline-delimited JSON. `{type:'status'}` lines carry the live checkout
    // phase (favouriting → fetching → preparing) delivered to `onStatus`; the
    // final line is `{type:'done', feature}` (resolved) or `{type:'error'}`
    // (rejected). Used by the interactive PR picker so the overlay shows real
    // progress instead of a static spinner.
    createPrFeatureStreamed: async (
      repoId: string,
      number: number,
      onStatus: (status: { phase: string; message: string }) => void,
      parentFeatureId?: string | null,
      parentGroupId?: string | null,
      importOptions?: ReviewImportOptions,
    ): Promise<{ feature: Feature; alreadyImported: boolean }> => {
      const path = `/repos/${repoId}/pulls/stream`;
      const response = await doFetch(
        `${baseUrl}${path}`,
        jsonBody({
          number,
          parentFeatureId: parentFeatureId ?? null,
          parentGroupId: parentGroupId ?? null,
          ...importOptions,
        }),
      );
      if (!response.ok) {
        throw new ApiError(response.status, await errorMessage(response, path));
      }
      if (!response.body) {
        throw new ApiError(
          0,
          `Request failed: ${path} returned no stream. The backend may be starting up — please retry.`,
        );
      }
      let feature: Feature | null = null;
      let alreadyImported = false;
      let failure: ApiError | null = null;
      const handle = (line: string): void => {
        const event = JSON.parse(line) as
          | { type: 'status'; phase: string; message: string }
          | { type: 'done'; feature: Feature; alreadyImported?: boolean }
          | {
              type: 'error';
              status: number;
              error?: { error?: { message?: unknown } };
            };
        if (event.type === 'status') {
          onStatus({ phase: event.phase, message: event.message });
        } else if (event.type === 'done') {
          feature = event.feature;
          alreadyImported = event.alreadyImported ?? false;
        } else {
          const message = event.error?.error?.message;
          failure = new ApiError(
            event.status,
            typeof message === 'string' && message.trim().length > 0
              ? message
              : 'Failed to check out the pull request.',
          );
        }
      };
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const flush = (chunk: string): void => {
        buffer += chunk;
        let newline = buffer.indexOf('\n');
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line.length > 0) handle(line);
          newline = buffer.indexOf('\n');
        }
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        flush(decoder.decode(value, { stream: true }));
      }
      const tail = buffer.trim();
      if (tail.length > 0) handle(tail);
      if (failure) throw failure;
      if (!feature) {
        throw new ApiError(0, 'The pull request checkout did not complete.');
      }
      return { feature, alreadyImported };
    },
    getPrReview: (featureId: string) =>
      request<PrReview>(`/features/${featureId}/pr-review`),
    preparePrReview: (featureId: string) =>
      request<PrReview>(`/features/${featureId}/pr-review/prepare`, jsonBody({})),
    getReviewBoard: (featureId: string) =>
      request<ReviewBoard>(`/features/${featureId}/review-board`),
    getReviewConsoleContext: (featureId: string) =>
      request<{ context: string }>(`/features/${encodeURIComponent(featureId)}/review-board/console-context`),
    getReviewBoardSkills: (featureId: string, signal?: AbortSignal) =>
      request<ReviewRepositorySkills>(`/features/${encodeURIComponent(featureId)}/review-board/skills`, { signal }),
    loadReviewBoardContext: (featureId: string, signal?: AbortSignal) =>
      request<ReviewBoard>(`/features/${encodeURIComponent(featureId)}/review-board/context`,
        { ...jsonBody({}), signal }),
    configureReviewBoard: (featureId: string, options: ReviewOptions) =>
      request<ReviewBoard>(`/features/${featureId}/review-board/options`, jsonBody(options)),
    cancelReviewBoard: (featureId: string) =>
      request<ReviewBoard>(`/features/${featureId}/review-board/cancel`, jsonBody({})),
    manageReviewBoardFindings: (featureId: string, input: ReviewFindingMutation) =>
      request<ReviewBoard>(`/features/${featureId}/review-board/findings`, jsonBody(input)),
    getReviewBoardDiscussion: (featureId: string) =>
      request<ReviewDiscussion>(`/features/${featureId}/review-board/discussion`),
    getReviewBoardPublications: (featureId: string) =>
      request<ReviewPublication[]>(`/features/${featureId}/review-board/publications`),
    reconcileReviewBoardPublication: (featureId: string, key: string) =>
      request<ReviewPublication>(`/features/${featureId}/review-board/publications/reconcile`, jsonBody({ key })),
    analyzeReviewBoard: (featureId: string) =>
      request<ReviewBoard>(
        `/features/${featureId}/review-board/analyze`,
        jsonBody({}),
      ),
    analyzeReviewBoardPerspective: (
      featureId: string,
      perspectiveId: string,
      signal?: AbortSignal,
    ) =>
      request<PerspectiveAnalysis>(
        `/features/${featureId}/review-board/perspectives/${perspectiveId}/analyze`,
        { ...jsonBody({}), signal },
      ),
    // Server-side fan-out: one long-lived POST whose body is a stream of
    // newline-delimited JSON ReviewBoardPerspectiveEvents. The whole parallel
    // pass runs on the backend (bounded by the warm pool, reserving one
    // session), so the browser holds a single socket for the entire board
    // instead of one per perspective. Each event is delivered to `onEvent` as
    // it arrives; resolves when the stream ends (or the signal aborts).
    getPendingReviewBoards: () => request<string[]>('/review-board/queue'),
    settleReviewBoardQueue: (featureId: string) =>
      request<{ settled: boolean }>(`/features/${featureId}/review-board/queue/settle`, jsonBody({})),
    analyzeReviewBoardPerspectives: async (
      featureId: string,
      onEvent: (event: ReviewBoardPerspectiveEvent) => void,
      signal?: AbortSignal,
      hooks?: StreamHooks,
    ): Promise<void> => {
      const path = `/features/${featureId}/review-board/analyze-perspectives`;
      hooks?.onSent();
      const response = await doFetch(`${baseUrl}${path}`, {
        ...jsonBody({}),
        ...(signal ? { signal } : {}),
      });
      if (response.ok) hooks?.onResponse();
      await streamReviewBoardEvents(response, path, onEvent);
    },
    // Reattach (GET) to the feature's active review run without starting work:
    // replays its current per-perspective state, then tails it. When nothing is
    // running it sends one `done` event with the persisted run status.
    streamReviewBoardRun: async (
      featureId: string,
      onEvent: (event: ReviewBoardPerspectiveEvent) => void,
      signal?: AbortSignal,
      hooks?: StreamHooks,
    ): Promise<void> => {
      const path = `/features/${featureId}/review-board/run/stream`;
      hooks?.onSent();
      const response = await doFetch(`${baseUrl}${path}`, signal ? { signal } : {});
      if (response.ok) hooks?.onResponse();
      await streamReviewBoardEvents(response, path, onEvent);
    },
    chatReviewBoard: (
      featureId: string,
      perspectiveId: string | null,
      messages: ReviewBoardChatMessage[],
      context?: ReviewBoardChatContext | null,
    ) =>
      request<ReviewBoardChatReply>(
        `/features/${featureId}/review-board/chat`,
        jsonBody({ perspectiveId, messages, context: context ?? null }),
      ),
    getNewTask: (featureId: string, attachmentId: string) =>
      request<{ run: NewTaskRun | null }>(
        `/features/${featureId}/new-task/${attachmentId}`,
      ),
    getNewTaskFileDiff: (
      featureId: string,
      attachmentId: string,
      path: string,
    ) =>
      request<NewTaskFileDiff>(
        `/features/${featureId}/new-task/${attachmentId}/file-diff` +
          `?path=${encodeURIComponent(path)}`,
      ),
    saveNewTaskInputs: (
      featureId: string,
      attachmentId: string,
      inputs: { problem: string; context: string },
    ) =>
      request<NewTaskRun>(
        `/features/${featureId}/new-task/${attachmentId}/inputs`,
        jsonBody(inputs),
      ),
    planNewTask: async (
      featureId: string,
      attachmentId: string,
      onEvent: (event: NewTaskImplementEvent) => void,
      signal?: AbortSignal,
      options?: { baseBranch?: string; suggestion?: string },
    ): Promise<void> => {
      const path = `/features/${featureId}/new-task/${attachmentId}/plan`;
      const response = await doFetch(`${baseUrl}${path}`, {
        ...jsonBody(options ?? {}),
        ...(signal ? { signal } : {}),
      });
      await streamNewTaskEvents(response, path, onEvent);
    },
    // Long-lived POST whose body is a stream of newline-delimited JSON
    // NewTaskImplementEvents: the implement turn, PR creation and Review-Board
    // conversion all run on the backend behind a single socket. Each event is
    // delivered to `onEvent` as it arrives; resolves when the stream ends.
    implementNewTask: async (
      featureId: string,
      attachmentId: string,
      onEvent: (event: NewTaskImplementEvent) => void,
      signal?: AbortSignal,
    ): Promise<void> => {
      const path = `/features/${featureId}/new-task/${attachmentId}/implement`;
      const response = await doFetch(`${baseUrl}${path}`, {
        ...jsonBody({}),
        ...(signal ? { signal } : {}),
      });
      await streamNewTaskEvents(response, path, onEvent);
    },
    // Reconnect (GET) to a New Task run already in flight so a window returning
    // after a switch resumes the live logs. Replays buffered events then tails
    // live ones; ends immediately with no events when no run is active, letting
    // the caller fall back to its "interrupted — resume" affordance.
    streamNewTask: async (
      featureId: string,
      attachmentId: string,
      onEvent: (event: NewTaskImplementEvent) => void,
      signal?: AbortSignal,
    ): Promise<void> => {
      const path = `/features/${featureId}/new-task/${attachmentId}/stream`;
      const response = await doFetch(`${baseUrl}${path}`, {
        ...(signal ? { signal } : {}),
      });
      await streamNewTaskEvents(response, path, onEvent);
    },
    // Cancel-and-reset an in-flight New Task run: aborts the background
    // metasession (terminating any attached agent process) and resets the run
    // to a clean draft. Returns whether a live run was cancelled plus the reset
    // run (or null when none existed).
    cancelNewTask: (featureId: string, attachmentId: string) =>
      request<{ cancelled: boolean; run: NewTaskRun | null }>(
        `/features/${featureId}/new-task/${attachmentId}/cancel`,
        jsonBody({}),
      ),
    // One New Task plan refine-chat turn: post the full prior conversation plus
    // the new message; the server runs a single AI turn and returns the reply
    // plus the run, with the plan replaced when the turn revised it.
    refineNewTask: (
      featureId: string,
      attachmentId: string,
      history: RefineChatMessage[],
      message: string,
    ) =>
      request<NewTaskRefineResult>(
        `/features/${featureId}/new-task/${attachmentId}/refine`,
        jsonBody({ history, message }),
      ),
    applyRefinedNewTaskPlan: (
      featureId: string,
      attachmentId: string,
      plan: string,
    ) =>
      request<{ run: NewTaskRun }>(
        `/features/${featureId}/new-task/${attachmentId}/apply-plan`,
        jsonBody({ plan }),
      ),
    // Clarify the problem statement BEFORE planning: post the current (possibly
    // unsaved) problem + context; the server runs a lightweight AI turn and
    // returns a clearer rewrite plus the information still missing. Persists
    // nothing — the UI shows the result for the user to apply/insert.
    clarifyNewTask: (
      featureId: string,
      attachmentId: string,
      problem: string,
      context: string,
    ) =>
      request<NewTaskClarifyResult>(
        `/features/${featureId}/new-task/${attachmentId}/clarify`,
        jsonBody({ problem, context }),
      ),
    // Plan studio: the planning console's recent text for the live preview.
    getNewTaskConsole: (featureId: string, attachmentId: string, sessionId: string, signal?: AbortSignal) =>
      request<{ text: string }>(
        `/features/${featureId}/new-task/${attachmentId}/console?sessionId=${encodeURIComponent(sessionId)}`,
        signal ? { signal } : undefined,
      ),
    // Plan studio: one live-plan metasession turn over the console discussion.
    livePlanNewTask: (
      featureId: string,
      attachmentId: string,
      body: { sessionId?: string | null; notes?: string; previousPlan?: string },
      signal?: AbortSignal,
    ) =>
      request<NewTaskLivePlan>(
        `/features/${featureId}/new-task/${attachmentId}/live-plan`,
        { ...jsonBody(body), ...(signal ? { signal } : {}) },
      ),
    // Plan studio: adopt the agreed plan as the run's approved plan.
    adoptNewTaskPlan: (
      featureId: string,
      attachmentId: string,
      body: { problem: string; context?: string; plan: string; title?: string | null; summary?: string | null },
    ) =>
      request<{ run: NewTaskRun }>(
        `/features/${featureId}/new-task/${attachmentId}/adopt-plan`,
        jsonBody(body),
      ),
    getBugBash: (featureId: string, attachmentId: string) =>
      request<{ run: BugBashRun | null }>(
        `/features/${featureId}/bug-bash/${attachmentId}`,
      ),
    saveBugBashInputs: (
      featureId: string,
      attachmentId: string,
      inputs: BugBashInputs,
    ) =>
      request<BugBashRun>(
        `/features/${featureId}/bug-bash/${attachmentId}/inputs`,
        jsonBody(inputs),
      ),
    // Dynamically identify the information the bug bash still needs to run its
    // scenarios successfully, returning the run with freshly-generated
    // prerequisite questions for the user to answer.
    generateBugBashPrerequisites: (featureId: string, attachmentId: string) =>
      request<BugBashRun>(
        `/features/${featureId}/bug-bash/${attachmentId}/prerequisites`,
        jsonBody({}),
      ),
    // Persist the user's answers to the generated prerequisite questions.
    saveBugBashPrerequisiteAnswers: (
      featureId: string,
      attachmentId: string,
      answers: { id: string; answer: string }[],
    ) =>
      request<BugBashRun>(
        `/features/${featureId}/bug-bash/${attachmentId}/prerequisites/answers`,
        jsonBody({ answers }),
      ),
    // Long-lived POST that generates the reviewable scenarios in the background
    // (via the run hub) and streams newline-delimited progress events. Survives
    // this socket closing; reconnect with streamBugBash to keep watching.
    generateBugBash: async (
      featureId: string,
      attachmentId: string,
      onEvent: (event: BugBashStreamEvent) => void,
      signal?: AbortSignal,
    ): Promise<void> => {
      const path = `/features/${featureId}/bug-bash/${attachmentId}/generate`;
      const response = await doFetch(`${baseUrl}${path}`, {
        ...jsonBody({}),
        ...(signal ? { signal } : {}),
      });
      await streamBugBashEvents(response, path, onEvent);
    },
    // Long-lived POST that runs the accepted scenarios across the tester team
    // and compiles the report, streaming live agent + activity events.
    runBugBash: async (
      featureId: string,
      attachmentId: string,
      onEvent: (event: BugBashStreamEvent) => void,
      signal?: AbortSignal,
    ): Promise<void> => {
      const path = `/features/${featureId}/bug-bash/${attachmentId}/run`;
      const response = await doFetch(`${baseUrl}${path}`, {
        ...jsonBody({}),
        ...(signal ? { signal } : {}),
      });
      await streamBugBashEvents(response, path, onEvent);
    },
    // Reconnect (GET) to a Bug Bash pass already in flight so a window returning
    // after a switch resumes the live logs. Ends immediately with no events when
    // no pass is active, letting the caller fall back to its resume affordance.
    streamBugBash: async (
      featureId: string,
      attachmentId: string,
      onEvent: (event: BugBashStreamEvent) => void,
      signal?: AbortSignal,
    ): Promise<void> => {
      const path = `/features/${featureId}/bug-bash/${attachmentId}/stream`;
      const response = await doFetch(`${baseUrl}${path}`, {
        ...(signal ? { signal } : {}),
      });
      await streamBugBashEvents(response, path, onEvent);
    },
    // Cancel-and-reset an in-flight Bug Bash pass: aborts the background
    // metasession (terminating any attached agent process) and resets the run.
    cancelBugBash: (featureId: string, attachmentId: string) =>
      request<{ cancelled: boolean; run: BugBashRun | null }>(
        `/features/${featureId}/bug-bash/${attachmentId}/cancel`,
        jsonBody({}),
      ),
    // One Bug Bash scenario refine-chat turn: post the full prior conversation
    // plus the new message; the server runs a single AI turn and returns the
    // reply plus the run, with the scenarios replaced when the turn revised them.
    refineBugBash: (
      featureId: string,
      attachmentId: string,
      history: RefineChatMessage[],
      message: string,
    ) =>
      request<BugBashRefineResult>(
        `/features/${featureId}/bug-bash/${attachmentId}/refine`,
        jsonBody({ history, message }),
      ),
    refreshPrReview: (featureId: string) =>
      request<PrReview>(
        `/features/${featureId}/pr-review/refresh`,
        jsonBody({}),
      ),
    pullLatestPrReview: (featureId: string) =>
      request<PrReview>(
        `/features/${featureId}/pr-review/pull-latest`,
        jsonBody({}),
      ),
    retryPrReviewStep: (featureId: string, step: PrReviewStepKey) =>
      request<PrReview>(
        `/features/${featureId}/pr-review/steps/${step}/retry`,
        jsonBody({}),
      ),
    explainPrReviewFile: (featureId: string, path: string) =>
      request<PrReview>(
        `/features/${featureId}/pr-review/files/explain`,
        jsonBody({ path }),
      ),
    getPrReviewFileContent: (featureId: string, path: string) =>
      request<PrReviewFileContent>(
        `/features/${featureId}/pr-review/files/content?path=${encodeURIComponent(
          path,
        )}`,
      ),
    chatPrReviewGraph: (
      featureId: string,
      category: ChangeGraphCategory,
      messages: PrReviewChatMessage[],
    ) =>
      request<PrReviewChatReply>(
        `/features/${featureId}/pr-review/graph-chat`,
        jsonBody({ category, messages }),
      ),
    listPrReviewComments: (featureId: string) =>
      request<PrCommentThread[]>(
        `/features/${featureId}/pr-review/comments`,
      ),
    addPrReviewComment: (featureId: string, input: AddPrCommentInput) =>
      request<PrCommentThread>(
        `/features/${featureId}/pr-review/comments`,
        jsonBody(input),
      ),
    setPrReviewCommentStatus: (
      featureId: string,
      threadId: string,
      status: PrCommentThreadStatus,
    ) =>
      request<PrCommentThread>(
        `/features/${featureId}/pr-review/comments/${threadId}/status`,
        jsonBody({ status }),
      ),
    reactPrReviewComment: (
      featureId: string,
      threadId: string,
      commentId: string,
      content: PrReactionContent,
      on: boolean,
    ) =>
      request<PrComment>(
        `/features/${featureId}/pr-review/comments/${threadId}/comments/${commentId}/reactions`,
        jsonBody({ content, on }),
      ),
    approvePrReview: (featureId: string, input: {
      expectedHeadSha: string;
      expectedRunId?: string;
      expectedAssessmentRevision?: number;
    }) =>
      request<PrApprovalResult>(
        `/features/${featureId}/pr-review/approve`,
        jsonBody(input),
      ),
    exportPrReviewDescription: (featureId: string) =>
      request<PrDescriptionExportResult>(
        `/features/${featureId}/pr-review/export-description`,
        jsonBody({}),
      ),
    listWorktrees: () => request<ManagedWorktree[]>('/worktrees'),
    removeWorktree: (path: string) =>
      request<{ removed: true }>('/worktrees/remove', jsonBody({ path })),
    listFeatures: () => request<Feature[]>('/features'),
    getFeature: (id: string) => request<Feature>(`/features/${id}`),
    createFeature: (input: CreateFeatureInput, operation?: OperationOptions) =>
      request<Feature>('/features', jsonBody(input, operation?.operationKey)),
    renameFeature: (id: string, name: string) =>
      request<Feature>(`/features/${id}`, putBody({ name })),
    deleteFeature: (id: string) =>
      request<{ id: string }>(`/features/${id}`, del()),
    previewFeatureDeletion: (id: string) =>
      request<{ worktrees: FeatureDeletionWorktree[] }>(
        `/features/${id}/deletion-preview`,
      ),
    moveFeature: (input: MoveFeatureInput) =>
      request<Feature>(`/features/${input.id}/move`, jsonBody({
        targetRepoId: input.targetRepoId,
        targetIndex: input.targetIndex,
        targetParentFeatureId: input.targetParentFeatureId ?? null,
        targetParentGroupId: input.targetParentGroupId ?? null,
      })),
    deleteSession: (id: string) =>
      request<{ id: string }>(`/sessions/${id}`, del()),
    relaunchSession: (id: string, taskCheckoutId?: string) =>
      request<Session>(`/sessions/${id}/relaunch`, jsonBody({ taskCheckoutId })),
    getSession: (id: string) => request<Session>(`/sessions/${id}`),
    getTerminalPermission: (id: string) => request<{
      mode: 'standard' | 'administrator'; supported: boolean; reason: string | null;
      switching: boolean; needsConsent: boolean;
    }>(`/sessions/${encodeURIComponent(id)}/terminal-permission`),
    setTerminalPermission: (id: string, mode: 'standard' | 'administrator') => request<{
      mode: 'standard' | 'administrator'; supported: boolean; reason: string | null;
      switching: boolean; needsConsent: boolean;
    }>(`/sessions/${encodeURIComponent(id)}/terminal-permission`, jsonBody({ mode, confirmed: true })),
    createSessionTextAttachment: (id: string, body: Blob, signal: AbortSignal) =>
      request<unknown>(`/sessions/${encodeURIComponent(id)}/text-attachments`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body,
        signal,
      }),
    listTextAttachments: (signal?: AbortSignal) =>
      request<TextAttachmentsSnapshot>('/text-attachments', { signal }),
    deleteTextAttachment: (id: string, signal?: AbortSignal) =>
      request<{ attachmentId: string }>(`/text-attachments/${encodeURIComponent(id)}`, {
        method: 'DELETE', signal,
      }, undefined, TEXT_PASTE_TIMEOUT_MS),
    getFeatureEnvironment: (featureId: string) =>
      request<FeatureEnvironment>(`/features/${featureId}/environment`),
    renameSession: (id: string, name: string | null) =>
      request<Session>(`/sessions/${id}`, putBody({ name })),
    listSessions: (
      featureId: string,
      options: { includeInternal?: boolean } = {},
    ) =>
      request<Session[]>(
        `/features/${featureId}/sessions${
          options.includeInternal ? '?includeInternal=true' : ''
        }`,
      ),
    listGroups: (featureId: string) =>
      request<TreeGroup[]>(`/features/${featureId}/groups`),
    createGroup: (featureId: string, input: CreateGroupInput) =>
      request<TreeGroup>(`/features/${featureId}/groups`, jsonBody(input)),
    renameGroup: (groupId: string, name: string) =>
      request<TreeGroup>(`/groups/${groupId}`, putBody({ name })),
    deleteGroup: (groupId: string) =>
      request<{ id: string }>(`/groups/${groupId}`, del()),
    moveNode: (input: MoveNodeInput) =>
      request<{ moved: boolean }>('/tree/move', jsonBody(input)),
    startSession: (featureId: string, input: StartSessionInput) =>
      request<Session>(`/features/${featureId}/sessions`, jsonBody(input)),
    createTerminalSession: (
      featureId: string,
      input: StartTerminalSessionInput,
      operation?: OperationOptions,
    ) =>
      request<Session>(
        `/features/${featureId}/terminal-sessions`,
        jsonBody(input, operation?.operationKey),
      ),
    getFeatureUsage: (featureId: string) =>
      request<FeatureUsage>(`/features/${featureId}/usage`),
    getSessionUsageEvents: (sessionId: string) =>
      request<StoredUsage[]>(`/sessions/${sessionId}/usage`),
    listSessionPrompts: (sessionId: string, options?: { signal?: AbortSignal }) =>
      request<SessionPrompt[]>(
        `/sessions/${encodeURIComponent(sessionId)}/prompts`,
        options,
        (body) => Array.isArray(body) ? null : 'Prompt history returned an unexpected response. Please retry.',
      ),
    getFeatureUsageEvents: (featureId: string) =>
      readUsagePages((path) => request<StoredUsage[]>(path), `/features/${featureId}/usage/events`),
    getRepoUsageEvents: (repoId: string) =>
      readUsagePages((path) => request<StoredUsage[]>(path), `/repos/${repoId}/usage/events`),
    getWorkspaceTotals: () => request<UsageTotals>('/usage/totals'),
    getUsageSummary: (options?: { signal?: AbortSignal }) =>
      request<UsageSummary>('/usage/summary', options),
    getWorkspaceStats: () => request<WorkspaceStats>('/usage/workspace'),
    getIdeUsage: () => request<IdeUsage>('/usage/ide'),
    getUsageRollup: (granularity: UsageGranularity, window?: { from: string; to: string }) =>
      request<UsageRollup>(`/usage/rollup?granularity=${granularity}${window ? `&${new URLSearchParams(window)}` : ''}`),
    listUsageSessions: (query: { day: string; after: string; limit: string }) =>
      request<{ items: { sessionId: string; featureId: string; name: string | null; available: boolean; retained: boolean;
        inputTokens: number; outputTokens: number; nanoAiu: number | null }[]; nextCursor: string | null }>(`/usage/sessions?${new URLSearchParams(query)}`),
    getIdeUsageRollup: (granularity: UsageGranularity, window?: { from: string; to: string }) =>
      request<UsageRollup>(`/usage/ide/rollup?granularity=${granularity}${window ? `&${new URLSearchParams(window)}` : ''}`),
    getIdeActivity: () => request<IdeActivityFeed>('/usage/ide/activity'),
    getIdeOperationUsage: (window: { from: string; to: string }) =>
      request<{ activities: ActivityUsage[] }>(`/usage/ide/operations?${new URLSearchParams(window)}`),
    getSkillUsage: (scope: 'feature' | 'internal', window?: { from: string; to: string }) =>
      request<SkillUsageSnapshot>(`/usage/skills?scope=${scope}${window ? `&${new URLSearchParams(window)}` : ''}`),
    getFeatureSkillUsage: (featureId: string, window?: { from: string; to: string }) =>
      request<SkillUsageSnapshot>(`/features/${encodeURIComponent(featureId)}/skill-usage${window ? `?${new URLSearchParams(window)}` : ''}`),
    getFeatureUsageRollup: (featureId: string, granularity: UsageGranularity) =>
      request<UsageRollup>(
        `/features/${featureId}/usage/rollup?granularity=${granularity}`,
      ),
    getPlanUsage: () => request<PlanUsageState>('/usage/plan'),
    generateSummary: (featureId: string) =>
      request<FeatureSummary>(
        `/features/${featureId}/summary`,
        jsonBody({}),
      ),
    getSummary: (featureId: string) =>
      request<FeatureSummary>(`/features/${featureId}/summary`),
    getFeatureWorkSummary: (featureId: string) =>
      request<FeatureWorkSummary>(`/features/${featureId}/work-summary`),
    listProviders: () => request<ProviderInfo[]>('/providers'),
    listImportableSessions: () =>
      request<ImportableSession[]>('/importable-sessions'),
    importSession: (featureId: string, input: ImportSessionInput) =>
      request<Session>(
        `/features/${featureId}/import-session`,
        jsonBody(input),
      ),
    listModels: (providerId: string) =>
      request<ModelInfo[]>(`/providers/${providerId}/models`),
    listMcpProviders: () => request<McpProviderInfo[]>('/mcp/providers'),
    getMcpServers,
    inspectMcpServer: async (providerId: string, serverName: string) => {
      if (!inspectionBudgets.has(providerId)) await getMcpServers(providerId);
      const budget = inspectionBudgets.get(providerId);
      if (budget === undefined) {
        throw new ApiError(0, 'MCP inspection budget is unavailable. Refresh MCP configuration and retry; update the backend if this persists.');
      }
      return request<McpServerEntry>(
        `/mcp/providers/${encodeURIComponent(providerId)}/servers/${encodeURIComponent(serverName)}/tools`,
        undefined,
        undefined,
        budget,
      );
    },
    getMcpServerStatus: (providerId: string, serverName: string) =>
      request<McpServerStatus>(
        `/mcp/providers/${encodeURIComponent(providerId)}/servers/${encodeURIComponent(serverName)}/status`,
      ),
    putMcpServer: (providerId: string, input: McpServerInput) =>
      request<ProviderMcpConfig>(
        `/mcp/providers/${encodeURIComponent(providerId)}/servers`,
        putBody(input),
      ),
    removeMcpServer: (providerId: string, serverName: string) =>
      request<ProviderMcpConfig>(
        `/mcp/providers/${encodeURIComponent(providerId)}/servers/${encodeURIComponent(serverName)}`,
        { method: 'DELETE' },
      ),
    configureMcpBuiltin: (providerId: string, serverName: string, input: { arguments: string }) =>
      request<ProviderMcpConfig>(
        `/mcp/providers/${encodeURIComponent(providerId)}/servers/${encodeURIComponent(serverName)}/configure`,
        jsonBody(input),
      ),
    applyMcpToRunningSessions: (providerId: string) =>
      request<{ restartedSessions: number; failedSessions: number }>(
        `/mcp/providers/${encodeURIComponent(providerId)}/apply-to-sessions`,
        jsonBody({}),
      ),
    getMcpCommandOptions: (providerId: string, serverName: string) =>
      request<McpCommandOptionsInfo>(
        `/mcp/providers/${encodeURIComponent(providerId)}/servers/${encodeURIComponent(serverName)}/options`,
      ),
    startMcpAuthentication: (providerId: string, serverName: string) =>
      request<McpAuthenticationJob>(
        `/mcp/providers/${encodeURIComponent(providerId)}/servers/${encodeURIComponent(serverName)}/authentication`,
        { method: 'POST' },
      ),
    getMcpAuthentication: (providerId: string, serverName: string, jobId: string) =>
      request<McpAuthenticationJob>(
        `/mcp/providers/${encodeURIComponent(providerId)}/servers/${encodeURIComponent(serverName)}/authentication/${encodeURIComponent(jobId)}`,
      ),
    cancelMcpAuthentication: (providerId: string, serverName: string, jobId: string) =>
      request<McpAuthenticationJob>(
        `/mcp/providers/${encodeURIComponent(providerId)}/servers/${encodeURIComponent(serverName)}/authentication/${encodeURIComponent(jobId)}`,
        { method: 'DELETE' },
      ),
    setMcpServerEnabled: (providerId: string, serverName: string, enabled: boolean) =>
      request<ProviderMcpConfig>(
        `/mcp/providers/${encodeURIComponent(providerId)}/servers/${encodeURIComponent(serverName)}/enabled`,
        putBody({ enabled }),
      ),
    setMcpToolEnabled: (
      providerId: string,
      serverName: string,
      toolName: string,
      enabled: boolean,
    ) =>
      request<McpApplyResult>(
        `/mcp/providers/${encodeURIComponent(providerId)}/servers/${encodeURIComponent(serverName)}/tools/${encodeURIComponent(toolName)}`,
        putBody({ enabled }),
      ),
    restartMcpServer: (providerId: string, serverName: string) =>
      request<McpApplyResult>(
        `/mcp/providers/${encodeURIComponent(providerId)}/servers/${encodeURIComponent(serverName)}/restart`,
        jsonBody({}),
      ),
    listSkills: () => request<Skill[]>('/skills'),
    getSkill: (id: string) => request<Skill>(`/skills/${id}`),
    createSkill: (input: CreateSkillInput) =>
      request<Skill>('/skills', jsonBody(input)),
    updateSkill: (id: string, input: UpdateSkillInput) =>
      request<Skill>(`/skills/${id}`, putBody(input)),
    deleteSkill: (id: string) =>
      request<{ id: string }>(`/skills/${id}`, del()),
    tagSkill: (id: string, scope: SkillScope, targetId: string) =>
      request<SkillAttachment>(
        `/skills/${id}/attachments`,
        jsonBody({ scope, targetId }),
      ),
    untagSkill: (attachmentId: string) =>
      request<{ id: string }>(`/skills/attachments/${attachmentId}`, del()),
    listFeatureSkills: (featureId: string) =>
      request<TaggedSkill[]>(`/features/${featureId}/skills`),
    listSessionSkills: (sessionId: string) =>
      request<TaggedSkill[]>(`/sessions/${sessionId}/skills`),
    listSessionFiles: (sessionId: string) =>
      request<SessionFile[]>(`/sessions/${sessionId}/files`),
    getWorkingChanges: (sessionId: string, options: { scanUntracked?: boolean } = {}) =>
      request<WorkingChanges>(`/sessions/${encodeURIComponent(sessionId)}/changes${options.scanUntracked ? '?untracked=all' : ''}`),
    getWorkingFileDiff: (sessionId: string, path: string) =>
      request<WorkingFileDiff>(`/sessions/${encodeURIComponent(sessionId)}/changes/diff?path=${encodeURIComponent(path)}`),
    applyWorkingHunk: (sessionId: string, input: { path: string; hunkId: string; token: string; action: WorkingChangeAction }) =>
      request<WorkingActionResult>(`/sessions/${encodeURIComponent(sessionId)}/changes/hunk`, jsonBody(input)),
    applyWorkingFile: (sessionId: string, input: { path: string; token?: string; action: WorkingChangeAction }) =>
      request<WorkingActionResult>(`/sessions/${encodeURIComponent(sessionId)}/changes/file`, jsonBody(input)),
    applyWorkingFiles: (sessionId: string, input: { paths: string[]; action: 'stage' | 'revert' }) =>
      request<{ undo: WorkingUndoEntry | null }>(`/sessions/${encodeURIComponent(sessionId)}/changes/files`, jsonBody(input)),
    undoWorkingChange: (sessionId: string, undoId: string) =>
      request<{ restored: string[] }>(`/sessions/${encodeURIComponent(sessionId)}/changes/undo`, jsonBody({ undoId })),
    commitWorkingChanges: (sessionId: string, message: string) =>
      request<{ commit: string; files: number }>(`/sessions/${encodeURIComponent(sessionId)}/changes/commit`, jsonBody({ message })),
    getPullRequestPreview: (sessionId: string) =>
      request<PullRequestPreview>(`/sessions/${encodeURIComponent(sessionId)}/changes/preview`),
    getPreviewFileDiff: (sessionId: string, path: string) =>
      request<PreviewFileDiff>(`/sessions/${encodeURIComponent(sessionId)}/changes/preview/diff?path=${encodeURIComponent(path)}`),
    getPreviewFileContent: (sessionId: string, path: string) =>
      request<PreviewFileContent>(`/sessions/${encodeURIComponent(sessionId)}/changes/preview/content?path=${encodeURIComponent(path)}`),
    getSessionFileList: (sessionId: string) =>
      request<SessionFileList>(`/sessions/${encodeURIComponent(sessionId)}/changes/session-files`),
    getSessionFileContent: (sessionId: string, path: string) =>
      request<PreviewFileContent>(`/sessions/${encodeURIComponent(sessionId)}/changes/session-files/content?path=${encodeURIComponent(path)}`),
    getIdeCapabilities: () => request<IdeCapabilityList>('/ide/capabilities'),
    getStartupAnswers: () => request<{ answers: StartupAnswer[] }>('/terminal/startup-answers'),
    saveStartupAnswers: (answers: StartupAnswer[]) =>
      request<{ answers: StartupAnswer[] }>('/terminal/startup-answers', putBody({ answers })),
    updateIdeCapabilities: (input: { enabled?: boolean; commands?: Record<string, boolean>; approvals?: Record<string, boolean> }) =>
      request<IdeCapabilityList>('/ide/capabilities', putBody(input)),
    acknowledgeIdeCommand: (id: string) =>
      request<{ ok: boolean }>(`/ide/commands/${encodeURIComponent(id)}/ack`, jsonBody({})),
    completeIdeCommand: (id: string, outcome: IdeCommandOutcome) =>
      request<{ ok: boolean }>(`/ide/commands/${encodeURIComponent(id)}/result`, jsonBody(outcome)),
    getSessionChangeGraph: (sessionId: string) =>
      request<SessionChangeGraph>(`/sessions/${encodeURIComponent(sessionId)}/graphs/change`),
    explainSessionChange: (sessionId: string, path: string) =>
      request<SessionChangeExplanation>(`/sessions/${encodeURIComponent(sessionId)}/graphs/change/explain`, jsonBody({ path })),
    getSessionCodeGraph: (sessionId: string) =>
      request<SessionCodeGraph>(`/sessions/${encodeURIComponent(sessionId)}/graphs/code`),
    explainSessionImpact: (sessionId: string, projectId: string) =>
      request<SessionImpactExplanation>(`/sessions/${encodeURIComponent(sessionId)}/graphs/code/explain`, jsonBody({ projectId })),
    getSharedContext: async (scope: ContextScope, scopeId: string) => {
      const query = scopeId ? `?scopeId=${encodeURIComponent(scopeId)}` : '';
      try {
        return await request<SharedContextDoc>(`/context/${scope}${query}`);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          return null;
        }
        throw error;
      }
    },
    saveSharedContext: (scope: ContextScope, scopeId: string, content: string) =>
      request<SharedContextDoc>(
        `/context/${scope}`,
        putBody({ scopeId, content }),
      ),
    rememberSharedContext: (scope: ContextScope, scopeId: string, text: string) =>
      request<SharedContextDoc>(
        `/context/${scope}/remember`,
        jsonBody({ scopeId, text }),
      ),
    exportSkill: (id: string) => request<SkillExport>(`/skills/${id}/export`),
    exportSkills: () => request<SkillExport[]>('/skills/export'),
    importSkill: (payload: SkillExport) =>
      request<Skill>('/skills/import', jsonBody(payload)),
    listFeatureTasks: (featureId: string) =>
      request<FeatureTask[]>(`/features/${featureId}/tasks`),
    generateFeatureTasks: (featureId: string) =>
      request<FeatureTask[]>(`/features/${featureId}/tasks/generate`, jsonBody({})),
    addFeatureTask: (featureId: string, input: AddFeatureTaskInput) =>
      request<FeatureTask>(`/features/${featureId}/tasks`, jsonBody(input)),
    toggleFeatureTask: (taskId: string) =>
      request<FeatureTask>(`/tasks/${taskId}`, putBody({})),
    removeFeatureTask: (taskId: string) =>
      request<{ id: string }>(`/tasks/${taskId}`, del()),
    listPlannerTasks: () => request<PlannerTask[]>('/planner/tasks'),
    plannerTrackingStatus: () => request<PlannerTrackingStatus>('/planner/tracking'),
    setPlannerTracking: (enabled: boolean) => request<PlannerTrackingStatus>('/planner/tracking', putBody({ enabled })),
    plannerTaskEvidence: (taskId: string) => request<PlannerWorkProvenance | null>(`/planner/tasks/${taskId}/evidence`),
    meetingsStatus: () => request<MeetingsStatus>('/meetings/status'),
    setMeetingsEnabled: (enabled: boolean) => request<MeetingsStatus>('/meetings/status', putBody({ enabled })),
    syncMeetings: () => request<MeetingsStatus>('/meetings/sync', jsonBody({})),
    listMeetings: (from: string, to: string) =>
      request<MeetingView[]>(`/meetings?${new URLSearchParams({ from, to })}`),
    meetingStats: (from: string, to: string, granularity: MeetingGranularity) =>
      request<MeetingStats>(`/meetings/stats?${new URLSearchParams({ from, to, granularity })}`),
    createPlannerTask: (input: CreatePlannerTaskInput) =>
      request<PlannerTask>('/planner/tasks', jsonBody(input)),
    updatePlannerTask: (taskId: string, input: UpdatePlannerTaskInput) =>
      request<PlannerTask>(`/planner/tasks/${taskId}`, putBody(input)),
    removePlannerTask: (taskId: string) =>
      request<{ id: string }>(`/planner/tasks/${taskId}`, del()),
    generatePlannerSummary: (
      input: { scope: PlannerSummaryScope; date: string; prompt: string },
      signal?: AbortSignal,
    ) =>
      request<PlannerSummaryResult>('/planner/summary', {
        ...jsonBody(input),
        ...(signal ? { signal } : {}),
      }),
    getPlannerSummaryGuidance: () =>
      request<Record<PlannerSummaryScope, string>>('/planner/summary/guidance'),
    listAgents: () => request<AgentCatalogItem[]>('/agents'),
    getAgent: (agentId: string) =>
      request<AgentCatalogItem>(`/agents/${encodeURIComponent(agentId)}`),
    listFeatureAgents: (featureId: string) =>
      request<AttachedAgent[]>(`/features/${featureId}/agents`),
    listAvailableAgents: (featureId: string) =>
      request<AvailableAgent[]>(`/features/${featureId}/agents/available`),
    attachAgent: (featureId: string, agentId: string, operation?: OperationOptions) =>
      request<AgentAttachment>(
        `/features/${featureId}/agents`,
        jsonBody({ agentId }, operation?.operationKey),
      ),
    detachAgent: (attachmentId: string) =>
      request<{ id: string }>(`/agents/attachments/${attachmentId}`, del()),
    getConfig: () => request<ConfigResponse>('/config'),
    getCommandCatalog: () => request<CommandCatalogEntry[]>('/tools/commands'),
    updateConfig: (namespace: string, values: Record<string, unknown>) =>
      request<ConfigUpdateResult>(
        `/config/${encodeURIComponent(namespace)}`,
        putBody({ values }),
      ),
    resetConfig: (namespace: string) =>
      request<ConfigUpdateResult>(
        `/config/${encodeURIComponent(namespace)}`,
        del(),
      ),
    getMetaPools: () =>
      request<MetaPoolsStatus>('/meta/pools', undefined, validateMetaPoolsStatus),
    /** Pool status without per-session history, for frequent pollers. */
    getMetaPoolsSummary: () =>
      request<MetaPoolsStatus>('/meta/pools?view=summary', undefined, validateMetaPoolsStatus),
    resizeMetaPool: (size: number, limits: { reservedSize?: number; sessionMemoryMb?: number } = {}) =>
      request<MetaPoolsStatus>(
        '/meta/pools/resize',
        jsonBody({ size, ...limits }),
        validateMetaPoolsStatus,
      ),
    recoverMetaPool: () =>
      request<MetaPoolsStatus>('/meta/pools/recover', jsonBody({}), validateMetaPoolsStatus),
    restartMetaPool: () =>
      request<MetaPoolsStatus>('/meta/pools/restart', jsonBody({}), validateMetaPoolsStatus),
    recycleMetaSession: (sessionId: string) =>
      request<MetaPoolsStatus>(`/meta/pools/sessions/${encodeURIComponent(sessionId)}/recycle`, jsonBody({}), validateMetaPoolsStatus),
    stopMetaSession: (sessionId: string) =>
      request<MetaPoolsStatus>(`/meta/pools/sessions/${encodeURIComponent(sessionId)}/stop`, jsonBody({}), validateMetaPoolsStatus),
    promptMetaSession: (sessionId: string, prompt: string) =>
      request<{ text: string }>(`/meta/pools/sessions/${encodeURIComponent(sessionId)}/prompt`, jsonBody({ prompt }), undefined, 10 * 60_000),
    setMetaCredentialSource: (source: 'auto' | MetaCredentialSource) =>
      request<MetaPoolsStatus>('/meta/pools/credential-source', putBody({ source }), validateMetaPoolsStatus),
    getMetaUsage: (hours = 24) =>
      request<MetaUsageSummary>(`/meta/pools/usage?hours=${hours}`),    getMetaSettings: () => request<MetaSettings>('/meta/settings'),
    updateMetaSettings: (patch: Partial<Pick<MetaSettings, 'providerId' | 'model'>>) =>
      request<MetaSettings>('/meta/settings', putBody(patch)),
    getMetaModels: () => request<MetaModelOption[]>('/meta/models'),
    askSettingsAssistant: (input: {
      namespace: string;
      key?: string;
      question: string;
    }) =>
      request<{ answer: string }>('/config/assistant', jsonBody(input)),
    searchSettings: (input: {
      query: string;
      namespaces?: string[];
      ui: Array<{ id: string; label: string; description: string }>;
    }) => request<{
      suggestions: Array<{ id: string; label: string; description: string; reason: string }>;
      limited: boolean;
    }>('/config/search', jsonBody(input), undefined, 60_000),
    improvePrompt: (draft: string) =>
      request<{ prompt: string }>('/prompts/improve', jsonBody({ draft }), undefined, 60_000),
    getAgencyStatus: () => request<AgencyStatus>('/agency/status'),
    getSystemHealth: () => request<SystemHealthReport>('/system-health'),
    getProviderBootstrap: async () => {
      const deadline = Date.now() + 5_000;
      let info = await request<ProviderSelectionInfo>('/providers/bootstrap', undefined, undefined, 5_000);
      for (let attempt = 0; attempt < 20 && Date.now() < deadline && info.providers.some((provider) =>
        provider.automation?.state === 'checking' &&
        (info.selectionRequired || !info.defaultProvider || provider.id === info.defaultProvider)); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(250, deadline - Date.now())));
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        info = await request<ProviderSelectionInfo>('/providers/bootstrap', undefined, undefined, remaining);
      }
      return info;
    },
    selectProvider: (providerId: string, options?: { remember?: boolean }) =>
      request<ProviderSelectionInfo>('/providers/selection', jsonBody({ providerId, ...options }), undefined, GET_TIMEOUT_MS),
    switchProvider: (input: { providerId: string; remember: boolean; expectedRevision: number }) =>
      request<ProviderSelectionInfo>('/providers/switch', jsonBody(input), undefined, GET_TIMEOUT_MS),
    updateProviderPreferences: (input: { allowInternalAgency: boolean }) =>
      request<ProviderSelectionInfo>('/providers/preferences', putBody(input), undefined, GET_TIMEOUT_MS),
    stopIdleProviderWorkers: () =>
      request<unknown>('/providers/background/stop', jsonBody({}), undefined, GET_TIMEOUT_MS),
    getGithubStatus: () => request<GithubStatus>('/github/status'),
    listGithubAccounts: () => request<GithubAccount[]>('/github/accounts', undefined,
      (body) => Array.isArray(body) ? null : 'Saved GitHub accounts returned an unexpected response. Retry the check.'),
    githubSignInStart: () =>
      request<DeviceCodeStart>('/github/signin/start', jsonBody({})),
    githubSignInPoll: (deviceCode: string) =>
      request<DevicePollResult>(
        '/github/signin/poll',
        jsonBody({ deviceCode }),
      ),
    githubSignOut: (login?: string) =>
      request<GithubStatus>('/github/signout', jsonBody(login ? { login } : {})),
    getAzureStatus: (url?: string) =>
      request<AzureDevOpsStatus>(
        `/azure-devops/status${url ? `?url=${encodeURIComponent(url)}` : ''}`,
      ),
    getAzureAvatar: (url?: string) =>
      request<{ dataUrl: string | null; autoGenerated: boolean }>(
        `/azure-devops/avatar${url ? `?url=${encodeURIComponent(url)}` : ''}`,
      ),
    azureSignIn: (url?: string) =>
      request<AzureDevOpsStatus>(
        '/azure-devops/signin',
        jsonBody(url ? { url } : {}),
      ),
    azureSignOut: (url?: string) =>
      request<AzureDevOpsStatus>(
        '/azure-devops/signout',
        jsonBody(url ? { url } : {}),
      ),
    listAutomations: () =>
      request<{ automations: Automation[]; subagents: Subagent[] }>(
        '/automations',
      ),
    getAutomation: (id: string) =>
      request<AutomationDetail>(`/automations/${id}`),
    createAutomation: (input: CreateAutomationInput) =>
      request<Automation>('/automations', jsonBody(input)),
    pauseAutomation: (id: string) =>
      request<Automation>(`/automations/${id}/pause`, jsonBody({})),
    resumeAutomation: (id: string) =>
      request<Automation>(`/automations/${id}/resume`, jsonBody({})),
    cancelAutomation: (id: string) =>
      request<Automation>(`/automations/${id}/cancel`, jsonBody({})),
    runAutomation: (id: string, input?: RunAutomationInput) =>
      request<Automation>(`/automations/${id}/run`, jsonBody(input ?? {})),
    updateAutomationInterval: (id: string, intervalMs: number) =>
      request<Automation>(
        `/automations/${id}/interval`,
        jsonBody({ intervalMs }),
      ),
    deleteAutomation: (id: string) =>
      request<{ id: string }>(`/automations/${id}`, del()),
  };
  return inLongRequestLane(client, LONG_REQUEST_METHODS, longLane);
}

/**
 * Lifecycle callbacks for a long-lived stream. `onSent` fires once the request
 * has left its client lane and is being sent (start idle watchdogs here, never
 * while still queued); `onResponse` fires when the server answered with an OK
 * status, i.e. the request provably reached it.
 */
export interface StreamHooks {
  onSent(): void;
  onResponse(): void;
}

/**
 * Requests that hold a browser connection for a whole AI turn or stream. They
 * share one bounded lane (see request-lane.ts) so quick reads such as
 * Settings, `/config` and `/meta/pools` always find a free connection.
 *
 * Passive reattach/watch streams (`streamReviewBoardRun`, `streamNewTask`,
 * `streamBugBash`) deliberately stay in this lane: each holds a real socket for
 * as long as its run lasts, and Chromium allows only 6 per origin, so a
 * separate lane (or none) would let observers eat the connections reserved for
 * the usage SSE and quick reads. A start queued behind them simply waits for a
 * slot; callers arm idle watchdogs from {@link StreamHooks.onSent}, so time
 * spent queued is never mistaken for a lost stream.
 */
export const LONG_REQUEST_METHODS = [
  'analyzeRepoInsights', 'createPrFeatureStreamed',
  'analyzeReviewBoard', 'analyzeReviewBoardPerspective', 'analyzeReviewBoardPerspectives', 'streamReviewBoardRun', 'chatReviewBoard',
  'planNewTask', 'implementNewTask', 'streamNewTask', 'refineNewTask', 'clarifyNewTask', 'livePlanNewTask',
  'generateBugBash', 'runBugBash', 'streamBugBash', 'refineBugBash',
  'explainPrReviewFile', 'chatPrReviewGraph', 'explainSessionChange', 'explainSessionImpact',
  'searchSettings', 'improvePrompt', 'promptMetaSession',
] as const;

/** Runs the named client methods through `lane`; a trailing AbortSignal argument cancels a queued wait. */
export function inLongRequestLane<T extends Record<string, unknown>>(
  client: T,
  methods: readonly string[],
  lane: RequestLane,
): T {
  const wrapped: Record<string, unknown> = { ...client };
  for (const name of methods) {
    const method = client[name] as (...args: unknown[]) => Promise<unknown>;
    wrapped[name] = (...args: unknown[]) => {
      const signal = args.find((arg): arg is AbortSignal => arg instanceof AbortSignal);
      return lane.run(() => method(...args), signal);
    };
  }
  return wrapped as T;
}

export type ApiClient = ReturnType<typeof createApiClient>;
