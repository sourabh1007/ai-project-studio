import type { ConfigObject } from '../config/config-contract.js';
import type { ConfigSchemaRegistry } from '../config/config-schema-registry.js';
import type { ConfigOverrideService } from '../config/config-override-service.js';
import type { Logger } from '../kernel/logger.js';
import type { IdeControlService } from '../ide-control/ide-control-service.js';
import { createIdeControlRoutes } from './ide-control-controller.js';
import { createStartupAnswersRoutes, type StartupAnswersControllerDeps } from './startup-answers-controller.js';
import { createClientLogRoutes } from './client-log-controller.js';
import type { FeatureAnalyticsService } from '../aggregation/feature-analytics.js';
import type { FeatureService } from '../feature/feature-service.js';
import type { FeatureWorkSummaryService } from '../feature/feature-work-summary-contract.js';
import type { SessionFilesStore } from '../session-files/session-files-contract.js';
import type { WorkingChangesService } from '../working-changes/working-changes-contract.js';
import type { SessionGraphsService } from '../session-graphs/session-graphs-contract.js';
import type { SessionSummarizer } from '../session-summary/session-summary-contract.js';
import type { SessionImportService } from '../session-import/session-import-contract.js';
import type { SkillsService } from '../skills/skills-service.js';
import type { FeatureTasksService } from '../feature-tasks/feature-tasks-service.js';
import type { PlannerService } from '../planner/planner-service.js';
import type { PlannerSummarizer } from '../planner-summary/planner-summary-contract.js';
import type { FeatureTreeService } from '../feature-tree/feature-tree-service.js';
import type { IdeUsageService } from '../ide-usage/ide-usage-service.js';
import type { UsageRollupService } from '../usage-rollup/usage-rollup-service.js';
import type { MetaUsageRepo } from '../meta/meta-usage-contract.js';
import type { PlanUsageService } from '../plan-usage/plan-usage-service.js';
import type { ModelCatalogService } from '../meta/model-catalog/model-catalog-service.js';
import type { UsageDetailService } from '../usage-detail/usage-detail-service.js';
import type { McpService } from '../mcp/mcp-service.js';
import type { McpUsageRepo } from '../mcp-usage/mcp-usage-contract.js';
import type { Clock } from '../kernel/clock.js';
import type { ProviderRegistry } from '../provider/provider-registry.js';
import type { ProviderResolver } from '../provider/provider-resolver.js';
import type { SessionConfig } from '../session/config.js';
import type { SessionFactory } from '../session/session-factory.js';
import type { SessionLauncher } from '../session/session-launcher.js';
import type { SessionRepo } from '../session/session-repo-port.js';
import type { Session } from '../session/session-contract.js';
import type { FeatureEnvironment } from '../feature/feature-environment.js';
import type { FeatureSummarizer } from '../summarizer/summarizer-contract.js';
import type { SummaryStore } from '../summarizer/summary-store-port.js';
import type { WorkspaceAdmin } from '../workspace/workspace-admin-service.js';
import type { AgencyStatus } from '../agency-bootstrap/agency-bootstrapper.js';
import { createAgencyRoutes } from './agency-controller.js';
import { createPromptUsageRoutes } from './prompt-usage-controller.js';
import type { PromptUsageRepo } from '../meta/prompt-usage-contract.js';
import { createHealthRoutes, type HealthControllerDeps } from './health-controller.js';
import { createSystemHealthRoutes } from './system-health-controller.js';
import type { HealthReportService } from '../health/health-contract.js';
import { createResourcesRoutes } from './resources-controller.js';
import { createBackgroundJobsRoutes } from './background-jobs-controller.js';
import type { BackgroundJobs } from '../background-jobs/background-jobs-service.js';
import type { ResourcesService } from '../resources/resources-contract.js';
import { createActiveSessionsRoutes } from './active-sessions-controller.js';
import type { ActiveSessionsService } from '../active-sessions/active-sessions-contract.js';
import { createIdentityRoutes } from './identity-controller.js';
import type { GithubAuthStatus } from '../github-auth/github-auth-service.js';
import type {
  DeviceCodeStart,
  DevicePollResult,
} from '../github-auth/github-device-auth.js';
import { createGithubRoutes, type GithubControllerDeps } from './github-controller.js';
import type {
  AzureDevOpsStatus,
  AzureTarget,
} from '../azure-auth/azure-devops-auth.js';
import type { AzureAvatar } from '../azure-auth/azure-avatar.js';
import { createAzureRoutes } from './azure-controller.js';
import type { RepoService } from '../repo/repo-service.js';
import type { CreateRepositoryInput } from '../repo/repo-contract.js';
import type { RemoteRepo } from '../repo/remote-repo-contract.js';
import type {
  RemoteWorkItem,
  RemoteIssue,
} from '../repo/remote-import-contract.js';
import type { IssueFilter } from '../repo/github-issue-lister.js';
import type { WorkItemFilter } from '../repo/azure-workitem-lister.js';
import type { ProvisionRepoInput } from '../repo/repo-provisioner.js';
import type { CloneJobs } from '../repo/clone-jobs.js';
import type { PrFeatureService } from '../repo/pr-feature-service.js';
import type { PrReviewService } from '../pr-review/pr-review-service.js';
import type { PrCommentsService } from '../pr-review/pr-comments-contract.js';
import type { PrApprovalService } from '../pr-review/pr-approval-contract.js';
import type { PrDescriptionService } from '../pr-review/pr-description-contract.js';
import type { RepositoryContextCoordinator } from '../repository-context/repository-context-coordinator.js';
import type { RepoInsightsService } from '../repo-insights/repo-insights-service.js';
import { createRepoRoutes } from './repo-controller.js';
import { createAggregateRoutes, type AggregateControllerDeps } from './aggregate-controller.js';
import { createUsageDetailRoutes } from './usage-detail-controller.js';
import { createMcpUsageRoutes } from './mcp-usage-controller.js';
import { createConfigRoutes } from './config-controller.js';
import { createCommandCatalogRoutes } from './command-catalog-controller.js';
import type { CommandCatalogEntry } from '../tools/command-catalog.js';
import { createSettingsAssistantRoutes } from './settings-assistant-controller.js';
import type { SettingsAssistant } from '../config/settings-assistant.js';
import { createPromptImproverRoutes } from './prompt-improver-controller.js';
import type { PromptImprover } from '../prompt-improver/prompt-improver.js';
import type { FieldMeta } from '../config/config-schema-describe.js';
import { createMetaPoolsRoutes, type MetaPoolLimits, type MetaPoolsControllerDeps } from './meta-pools-controller.js';
import { createMetaOperationsRoutes, type MetaOperationsControllerDeps } from './meta-operations-controller.js';
import {
  createMetaSettingsRoutes,
  type MetaSettingsView,
} from './meta-settings-controller.js';
import type { MetaPoolsStatus } from '../meta/pooled-meta-runner.js';
import { createFeatureRoutes } from './feature-controller.js';
import { createProviderRoutes, type ProviderBootstrapInfo } from './provider-controller.js';
import type { ProviderExecutionPolicy } from '../provider/active-provider.js';
import { createMcpRoutes } from './mcp-controller.js';
import { createSessionRoutes } from './session-controller.js';
import { createTerminalRoutes } from './terminal-controller.js';
import { createTerminalPermissionRoutes } from './terminal-permissions-controller.js';
import type { TerminalPermissions } from '../terminal/terminal-permissions.js';
import { createSummaryRoutes } from './summary-controller.js';
import { createWorkSummaryRoutes } from './work-summary-controller.js';
import { createSessionFilesRoutes } from './session-files-controller.js';
import { createWorkingChangesRoutes } from './working-changes-controller.js';
import { createSessionGraphsRoutes } from './session-graphs-controller.js';
import { createTextAttachmentRoutes } from './text-attachments-controller.js';
import type { TextAttachments } from '../text-attachments/text-attachments-contract.js';
import { createSessionSummaryRoutes } from './session-summary-controller.js';
import { createSessionImportRoutes } from './session-import-controller.js';
import { createSkillsRoutes } from './skills-controller.js';
import { createSkillUsageRoutes } from './skill-usage-controller.js';
import type { SkillUsageRepo } from '../skill-usage/skill-usage-contract.js';
import type { SkillUsageConfig } from '../skill-usage/config.js';
import { createFeatureTasksRoutes } from './feature-tasks-controller.js';
import { createPlannerRoutes } from './planner-controller.js';
import { createPlannerTrackingRoutes, type PlannerTrackingRoutesDeps } from './planner-tracking-controller.js';
import { createPlannerSummaryRoutes } from './planner-summary-controller.js';
import { createMeetingsRoutes, type MeetingsRoutesDeps } from './meetings-controller.js';
import { createFeatureTreeRoutes } from './feature-tree-controller.js';
import { createPrReviewRoutes } from './pr-review-controller.js';
import { createReviewBoardRoutes } from './review-board-controller.js';
import type { ReviewBoardService } from '../review-board/review-board-contract.js';
import type { ReviewBoardQueue } from '../review-board/review-board-queue.js';
import { createNewTaskRoutes } from './new-task-controller.js';
import type { NewTaskService } from '../new-task/new-task-contract.js';
import { createBugBashRoutes } from './bug-bash-controller.js';
import type { BugBashService } from '../bug-bash/bug-bash-contract.js';
import { createAgentRoutes } from './agent-controller.js';
import type { ClientOperations } from '../client-operations/client-operations-contract.js';
import type { AgentService } from '../agents/agent-service.js';
import { createWorktreeRoutes } from './worktree-controller.js';
import type { WorktreeService } from '../worktrees/worktree-contract.js';
import { createAutomationRoutes } from './automation-controller.js';
import type { AutomationService } from '../automation/automation-service.js';
import type { AutomationScheduler } from '../automation/automation-scheduler.js';
import type { SubagentService } from '../automation/subagent-service.js';
import { createIdeUsageRoutes } from './ide-usage-controller.js';
import { createUsageRollupRoutes } from './usage-rollup-controller.js';
import { createPlanUsageRoutes } from './plan-usage-controller.js';
import { createSelfHealRoutes } from './self-heal-controller.js';
import type { SelfHealService } from '../self-heal/self-heal-contract.js';
import { createMetaModelsRoutes } from './meta-models-controller.js';
import { createContextRoutes } from './context-controller.js';
import type { Route } from './http-contract.js';
import { applyRouteOwnership } from './route-ownership.js';
import type { SessionBootstrap } from '../session-bootstrap/session-bootstrap.js';
import type { ContextService } from '../context-store/context-service.js';
import type { PromptHistoryReader } from '../copilot-history/copilot-history-contract.js';
import type { FeatureTasksRepo } from '../feature-tasks/feature-tasks-repo-port.js';
import type { FeatureGroupsRepo } from '../feature-tree/feature-groups-repo-port.js';

export interface ApiRoutesDeps {
  /** Durable client operation keys making feature/session/agent creates idempotent. */
  operations: ClientOperations;
  validateGithubAccount?: (login: string) => Promise<void>;
  resources?: HealthControllerDeps['resources'];
  appResources?: ResourcesService;
  backgroundJobs?: BackgroundJobs;
  /** Optional read-only active-session debugger supplied by the composition root. */
  activeSessions?: ActiveSessionsService;
  features: FeatureService;
  admin: WorkspaceAdmin;
  launcher: SessionLauncher;
  resolver: ProviderResolver;
  factory: SessionFactory;
  sessionConfig: SessionConfig;
  sessions: SessionRepo;
  sessionHistory: PromptHistoryReader;
  usageSummary?: AggregateControllerDeps['summary'];
  /**
   * Resolves the working directory a feature's sessions must launch in (PR
   * worktree for PR features, else repo checkout). Threaded to the session
   * launcher so `/features/:id/sessions` pins the cwd like the terminal path.
   */
  resolveSessionCwd?: (featureId: string, taskCheckoutId?: string) => string | undefined;
  /**
   * Resolves a feature's full environment (cwd + current branch) for the
   * cross-feature move consent dialog.
   */
  resolveSessionEnvironment: (featureId: string) => Promise<FeatureEnvironment>;
  /**
   * Relaunches a session's live terminal in its feature's current working
   * directory, so a consented cross-feature move switches the running CLI's
   * branch immediately.
   */
  relaunchSession: (session: Session, taskCheckoutId?: string) => Promise<void>;
  terminalPermissions?: TerminalPermissions;
  providers: ProviderRegistry;
  /** Default provider + each provider's install state for the first-run UI. */
  providerBootstrapInfo: () => ProviderBootstrapInfo;
  /** Awaited by CLI install-status routes so discovery misses are probed asynchronously. */
  cliDiscoveryReady?: () => Promise<void>;
  executionPolicy?: ProviderExecutionPolicy;
  drainProviderWork?: () => Promise<void>;
  updateInternalAgencyOptIn?: (enabled: boolean) => void;
  isProviderEligible?: (providerId: string) => boolean;
  isConfigNamespaceExposed?: (namespace: string) => boolean;
  /** True when signed in with a Microsoft identity (gates Agency exposure). */
  microsoftSignedIn: () => boolean;
  aggregates: FeatureAnalyticsService;
  summarizer: FeatureSummarizer;
  summaries: SummaryStore;
  workSummaries: FeatureWorkSummaryService;
  sessionFiles: Pick<SessionFilesStore, 'list'>;
  workingChanges?: WorkingChangesService;
  /** Change graph and Code graph for a session; omitted when disabled. */
  sessionGraphs?: SessionGraphsService;
  textAttachments?: TextAttachments;
  sessionSummaries: SessionSummarizer;
  imports: SessionImportService;
  skills: SkillsService;
  skillUsage?: { usage: SkillUsageRepo; config: SkillUsageConfig };
  sessionBootstrap: SessionBootstrap;
  /** Applies a freshly-tagged session skill to that session's live terminal. */
  injectSessionSkill?: (sessionId: string, skillId: string) => void;
  /** Reverses a session skill on its live terminal when it is untagged. */
  removeSessionSkill?: (sessionId: string, skillId: string) => void;
  tasks: FeatureTasksService;
  planner: PlannerService;
  plannerTracking?: PlannerTrackingRoutesDeps;
  meetings?: MeetingsRoutesDeps;
  plannerSummarizer: PlannerSummarizer;
  taskLookup: Pick<FeatureTasksRepo, 'get'>;
  tree: FeatureTreeService;
  groupLookup: Pick<FeatureGroupsRepo, 'get'>;
  ideUsage: IdeUsageService;
  usageRollups: UsageRollupService;
  usageSessions?: import('../usage-rollup/usage-rollup-contract.js').UsageSessionReader;
  usageOperations?: import('../usage-rollup/usage-rollup-contract.js').UsageOperationReader;
  metaUsageLookup: Pick<MetaUsageRepo, 'listRecent'>;
  usageActivityLimit: number;
  planUsage: PlanUsageService;
  /** Self-healing service for environment problems (missing CLI, config). */
  selfHeal: SelfHealService;
  /** Aggregated system-health report (subsystem probes + provider health). */
  systemHealth: HealthReportService;
  /** Selectable AI model catalog (ids, names, pricing hints) for metasessions. */
  metaModels: ModelCatalogService;
  usageDetail: UsageDetailService;
  mcp: McpService;
  configRegistry: ConfigSchemaRegistry;
  commandCatalog?: readonly CommandCatalogEntry[];
  currentConfig: ConfigObject;
  /**
   * Dotted config paths whose values were resolved from secret references and
   * must be redacted from `GET /config`.
   */
  configSecretPaths: readonly string[];
  /** Persisted, per-namespace config override editing. */
  configOverrides: ConfigOverrideService;
  /** AI helper that explains settings and recommends values. */
  settingsAssistant: SettingsAssistant;
  /** Rewrites a draft console prompt for clarity; never submits it. */
  promptImprover?: PromptImprover;
  /** Lazily yields per-namespace schema metadata for the settings assistant. */
  configSchema: () => Record<string, FieldMeta>;
  /** Live warm metasession pool status for the Settings page. */
  metaPools: () => MetaPoolsStatus;
  metaOperations: MetaOperationsControllerDeps;
  promptUsage?: PromptUsageRepo;
  /** Live-resizes the shared warm pool (no restart), returning status. */
  resizeMetaPool: (size: number, limits?: MetaPoolLimits) => MetaPoolsStatus;
  /**
   * Live shared headless process budget, stamped onto every pool response by
   * the controller so no route can answer with a partial status.
   */
  metaPoolsProcessAdmission?: () => MetaPoolsStatus['processAdmission'];
  /** Recovery, restart, per-session controls, credential source and usage for the pool. */
  metaPoolControl: Omit<MetaPoolsControllerDeps, 'status' | 'resize' | 'processAdmission'>;
  /** Current runtime meta AI provider/model for the status bar. */
  metaSettings: () => MetaSettingsView;
  /** Applies a runtime meta AI provider/model change (no restart). */
  updateMetaSettings: (patch: {
    providerId?: string;
    model?: string;
  }) => MetaSettingsView | Promise<MetaSettingsView>;
  /** Reports whether the bundled `agency` CLI is installed. */
  agencyStatus: () => AgencyStatus;
  /** Reports the IDE's current GitHub authentication status. */
  githubStatus: () => Promise<GithubAuthStatus>;
  githubAccounts?: GithubControllerDeps['githubAccounts'];
  /** Begins an in-app GitHub device-flow sign-in. */
  githubSignInStart: () => Promise<DeviceCodeStart>;
  /** Polls an in-app GitHub device-flow sign-in for completion. */
  githubSignInPoll: (deviceCode: string) => Promise<DevicePollResult>;
  /** Logs the IDE's GitHub account out and returns the resulting status. */
  githubSignOut: (login?: string) => Promise<GithubAuthStatus>;
  /** Reports whether GCM has a cached Azure DevOps credential for a target. */
  azureStatus: (target: AzureTarget) => Promise<AzureDevOpsStatus>;
  /** Triggers an interactive Azure DevOps sign-in and caches the credential. */
  azureSignIn: (target: AzureTarget) => Promise<AzureDevOpsStatus>;
  /** Erases GCM's cached Azure DevOps credential for the target. */
  azureSignOut: (target: AzureTarget) => Promise<AzureDevOpsStatus>;
  /** The signed-in Microsoft account's Azure DevOps profile picture. */
  azureAvatar: (target: AzureTarget) => Promise<AzureAvatar>;
  /** The repository layer the workspace is organized around. */
  repos: RepoService;
  repositoryContexts: RepositoryContextCoordinator;
  repoInsights: RepoInsightsService;
  /** Clones or attaches an existing checkout, yielding a repo create input. */
  provisionRepo: (input: ProvisionRepoInput) => Promise<CreateRepositoryInput>;
  /** Background clones for the Add repository dialog. */
  cloneJobs: CloneJobs;
  /** Lists the authenticated user's GitHub repositories. */
  listGithubRepos: () => Promise<RemoteRepo[]>;
  /** Lists repositories across an Azure DevOps organization's projects. */
  listAzureRepos: (org: string) => Promise<RemoteRepo[]>;
  /** Lists the active work items of a repository's Azure DevOps project. */
  listRepoWorkItems: (
    repoId: string,
    filter: WorkItemFilter,
  ) => Promise<RemoteWorkItem[]>;
  listRepoWorkItemComments: (
    repoId: string,
    workItemId: number,
  ) => Promise<string[]>;
  /** Lists the open issues of a repository (GitHub repositories only). */
  listRepoIssues: (repoId: string, filter: IssueFilter) => Promise<RemoteIssue[]>;
  /** Lists a repo's pull requests and turns one into a review feature. */
  prFeatures: PrFeatureService;
  /** Automated AI reviews for PR review features. */
  prReviews: PrReviewService;
  /** Derived, evidence-based Project Review Board for a review feature. */
  reviewBoard: ReviewBoardService;
  reviewQueue?: ReviewBoardQueue;
  /** The New Task agent: plan → implement → open PR for a feature's repo. */
  newTask: NewTaskService;
  /** The Bug Bash agent: generate → run edge-case scenarios for a feature. */
  bugBash: BugBashService;
  /** The attachable agent platform (catalog, per-feature attach/detach). */
  agents: AgentService;
  /** Live PR comment threads (list / add / resolve) for the review page. */
  prComments: PrCommentsService;
  /** Live PR approval for the review page. */
  prApprovals: PrApprovalService;
  /** Writes a review's problem statement + change graph into the PR description. */
  prDescriptions: PrDescriptionService;
  /** Lists and removes the git worktrees the app provisioned for PR reviews. */
  worktrees: WorktreeService;
  /** The layered shared-context store surfaced in the IDE. */
  context: Pick<ContextService, 'get' | 'setContent' | 'remember'>;
  /** Monitors & automations engine surfaced in the Automations menu. */
  automations: AutomationService;
  /** Live scheduler used to wake/abort lifecycle changes. */
  automationScheduler?: Pick<AutomationScheduler, 'abort' | 'kick'> &
    Partial<Pick<AutomationScheduler, 'runNow'>>;
  /** Tracked background AI subagents. */
  subagents: SubagentService;
  /** Per-launch token accepted by Studio MCP control routes. */
  controlToken?: string;
  /** Lets console sessions drive the IDE through switchable capabilities. */
  ideControl?: IdeControlService;
  /** Remembered answers to CLI startup questions. */
  startupAnswers?: StartupAnswersControllerDeps;
  /** Records proxy-measured per-MCP-server I/O reported by the launch proxy. */
  mcpUsage: McpUsageRepo;
  /** Clock used to stamp proxy-reported MCP usage. */
  clock: Clock;
  logger: Logger;
}

/** Assembles the full route table from every controller. */
export function createApiRoutes(deps: ApiRoutesDeps): Route[] {
  return applyRouteOwnership([
    ...createHealthRoutes({ resources: deps.resources }),
    ...createSystemHealthRoutes({ health: deps.systemHealth }),
    ...createResourcesRoutes(deps.appResources),
    ...createBackgroundJobsRoutes(deps.backgroundJobs),
    ...(deps.activeSessions ? createActiveSessionsRoutes(deps.activeSessions) : []),
    ...createIdentityRoutes(),
    ...createFeatureRoutes({ features: deps.features, admin: deps.admin, operations: deps.operations }),
    ...createSessionRoutes({
      launcher: deps.launcher,
      sessions: deps.sessions,
      admin: deps.admin,
      history: deps.sessionHistory,
      logger: deps.logger,
      resolveCwd: deps.resolveSessionCwd,
      resolveEnvironment: deps.resolveSessionEnvironment,
      relaunchSession: deps.relaunchSession,
    }),
    ...createTerminalRoutes({
      executionPolicy: deps.executionPolicy,
      resolver: deps.resolver,
      factory: deps.factory,
      sessions: deps.sessions,
      config: deps.sessionConfig,
      bootstrap: deps.sessionBootstrap,
      operations: deps.operations,
      validateGithubAccount: deps.validateGithubAccount,
    }),
    ...createTerminalPermissionRoutes({
      sessions: deps.sessions, permissions: deps.terminalPermissions, executionPolicy: deps.executionPolicy,
    }),
    ...createProviderRoutes({
      registry: deps.providers, bootstrapInfo: deps.providerBootstrapInfo, discoveryReady: deps.cliDiscoveryReady,
      microsoftSignedIn: deps.microsoftSignedIn,
      executionPolicy: deps.executionPolicy,
      isProviderEligible: deps.isProviderEligible,
      drainProviderWork: deps.drainProviderWork,
      updateInternalAgencyOptIn: deps.updateInternalAgencyOptIn,
    }),
    ...createMcpRoutes({ mcp: deps.mcp, controlToken: deps.controlToken }),
    ...createAggregateRoutes({ analytics: deps.aggregates, summary: deps.usageSummary }),
    ...createUsageDetailRoutes({ usageDetail: deps.usageDetail }),
    ...createMcpUsageRoutes({
      microsoftSignedIn: deps.microsoftSignedIn,
      mcpUsage: deps.mcpUsage,
      clock: deps.clock,
      controlToken: deps.controlToken,
    }),
    ...createSummaryRoutes({
      summarizer: deps.summarizer,
      summaries: deps.summaries,
    }),
    ...createWorkSummaryRoutes({ workSummaries: deps.workSummaries }),
    ...createSessionFilesRoutes({ sessionFiles: deps.sessionFiles }),
    ...(deps.workingChanges ? createWorkingChangesRoutes({ workingChanges: deps.workingChanges }) : []),
    ...(deps.sessionGraphs ? createSessionGraphsRoutes({ sessionGraphs: deps.sessionGraphs }) : []),
    ...(deps.textAttachments ? createTextAttachmentRoutes(deps.textAttachments) : []),
    ...createSessionSummaryRoutes({
      sessionSummaries: deps.sessionSummaries,
    }),
    ...createSessionImportRoutes({ imports: deps.imports }),
    ...createSkillsRoutes({
      skills: deps.skills,
      injectSessionSkill: deps.injectSessionSkill,
      removeSessionSkill: deps.removeSessionSkill,
    }),
    ...(deps.skillUsage ? createSkillUsageRoutes(deps.skillUsage) : []),
    ...createFeatureTasksRoutes({ tasks: deps.tasks }),
    ...createPlannerRoutes({ planner: deps.planner }),
    ...(deps.plannerTracking ? createPlannerTrackingRoutes(deps.plannerTracking) : []),
    ...(deps.meetings ? createMeetingsRoutes(deps.meetings) : []),
    ...createPlannerSummaryRoutes({ plannerSummarizer: deps.plannerSummarizer }),
    ...createFeatureTreeRoutes({ tree: deps.tree }),
    ...createPrReviewRoutes({
      prReviews: deps.prReviews,
      prComments: deps.prComments,
      prApprovals: deps.prApprovals,
      prDescriptions: deps.prDescriptions,
      prFeatures: deps.prFeatures,
    }),
    ...createReviewBoardRoutes({ reviewBoard: deps.reviewBoard, reviewQueue: deps.reviewQueue, prComments: deps.prComments }),
    ...createNewTaskRoutes({ newTask: deps.newTask }),
    ...createBugBashRoutes({ bugBash: deps.bugBash }),
    ...createAgentRoutes({ agents: deps.agents, operations: deps.operations }),
    ...createWorktreeRoutes({ worktrees: deps.worktrees }),
    ...createIdeUsageRoutes({ ideUsage: deps.ideUsage }),
    ...createUsageRollupRoutes({
      rollups: deps.usageRollups,
      sessions: deps.usageSessions,
      operations: deps.usageOperations,
      metaUsage: deps.metaUsageLookup,
      activityLimit: deps.usageActivityLimit,
      microsoftSignedIn: deps.microsoftSignedIn,
    }),
    ...createPlanUsageRoutes({ planUsage: deps.planUsage }),
    ...createSelfHealRoutes({ selfHeal: deps.selfHeal }),
    ...createMetaModelsRoutes({ metaModels: deps.metaModels }),
    ...createContextRoutes({ context: deps.context }),
    ...createAutomationRoutes({
      automations: deps.automations,
      scheduler: deps.automationScheduler,
      subagents: deps.subagents,
      controlToken: deps.controlToken,
    }),
    ...(deps.ideControl ? createIdeControlRoutes({ ideControl: deps.ideControl, controlToken: deps.controlToken }) : []),
    ...(deps.startupAnswers ? createStartupAnswersRoutes(deps.startupAnswers) : []),
    ...createClientLogRoutes({ logger: deps.logger, now: () => Date.now() }),
    ...createConfigRoutes({
      registry: deps.configRegistry,
      current: deps.currentConfig,
      secretPaths: deps.configSecretPaths,
      overrides: deps.configOverrides,
      isNamespaceExposed: deps.isConfigNamespaceExposed,
    }),
    ...createCommandCatalogRoutes({
      entries: deps.commandCatalog ?? [],
      exposed: deps.isConfigNamespaceExposed ?? (() => true),
    }),
    ...createSettingsAssistantRoutes({
      assistant: deps.settingsAssistant,
      schema: deps.configSchema,
      current: deps.currentConfig,
    }),
    ...(deps.promptImprover ? createPromptImproverRoutes({ improver: deps.promptImprover }) : []),
    ...createMetaOperationsRoutes({ ...deps.metaOperations, microsoftSignedIn: deps.microsoftSignedIn }),
    ...(deps.promptUsage ? createPromptUsageRoutes({
      usage: deps.promptUsage, maxEvents: deps.metaOperations.config.maxPageSize,
      microsoftSignedIn: deps.microsoftSignedIn,
    }) : []),
    ...createMetaPoolsRoutes({
      status: deps.metaPools,
      resize: deps.resizeMetaPool,
      processAdmission: deps.metaPoolsProcessAdmission,
      ...deps.metaPoolControl,
    }),
    ...createMetaSettingsRoutes({
      get: deps.metaSettings,
      update: deps.updateMetaSettings,
    }),
    ...createAgencyRoutes({ agencyStatus: deps.agencyStatus, discoveryReady: deps.cliDiscoveryReady }),
    ...createGithubRoutes({
      githubStatus: deps.githubStatus,
      githubAccounts: deps.githubAccounts,
      githubSignInStart: deps.githubSignInStart,
      githubSignInPoll: deps.githubSignInPoll,
      githubSignOut: deps.githubSignOut,
    }),
    ...createAzureRoutes({
      azureStatus: deps.azureStatus,
      azureSignIn: deps.azureSignIn,
      azureSignOut: deps.azureSignOut,
      azureAvatar: deps.azureAvatar,
    }),
    ...createRepoRoutes({
      repos: deps.repos,
      repositoryContexts: deps.repositoryContexts,
      repoInsights: deps.repoInsights,
      provision: deps.provisionRepo,
      cloneJobs: deps.cloneJobs,
      listGithubRepos: deps.listGithubRepos,
      listAzureRepos: deps.listAzureRepos,
      listRepoWorkItems: deps.listRepoWorkItems,
      listRepoWorkItemComments: deps.listRepoWorkItemComments,
      listRepoIssues: deps.listRepoIssues,
      prFeatures: deps.prFeatures,
    }),
  ], {
    features: deps.features,
    sessions: deps.sessions,
    taskLookup: deps.taskLookup,
    groupLookup: deps.groupLookup,
    skills: deps.skills,
    automations: deps.automations,
    subagents: deps.subagents,
  });
}
