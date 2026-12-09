import { z } from 'zod';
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
import type { RepositoryContextCoordinator } from '../repository-context/repository-context-coordinator.js';
import type { RepoInsightsService } from '../repo-insights/repo-insights-service.js';
import type { Route } from './http-contract.js';
import { parseInput } from './request-validation.js';
import { parseReviewOptions } from '../review-board/review-run.js';

const createRepoSchema = z.object({
  provider: z.enum(['github', 'azure-devops']),
  remoteUrl: z.string().min(1),
  name: z.string().min(1),
  defaultBranch: z.string().nullish(),
  localPath: z.string().min(1),
  mode: z.enum(['clone', 'existing']),
});

const cloneRepoSchema = createRepoSchema.omit({ mode: true });

const reprovisionRepoSchema = z.object({
  localPath: z.string().min(1),
  mode: z.enum(['clone', 'existing']),
});

const reviewPullSchema = z.object({
  number: z.number().int().positive().safe(),
  parentFeatureId: z.string().min(1).nullish(),
  parentGroupId: z.string().min(1).nullish(),
  autoReview: z.boolean().optional(),
  reviewOptions: z.unknown().optional(),
}).strict();

/** Shared with the streamed import so both paths reject the same invalid setup. */
export function parsePrImportInput(body: unknown) {
  const input = parseInput(reviewPullSchema, body);
  const { reviewOptions, ...rest } = input;
  return {
    ...rest,
    ...(reviewOptions !== undefined
      ? { reviewOptions: parseReviewOptions(reviewOptions) }
      : {}),
  };
}

const refreshContextSchema = z.object({}).strict().optional();

/** Trims a query value to a non-empty string, or undefined when blank/missing. */
function cleanQuery(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** Builds a work-item filter from the import query params, defaulting to @Me. */
export function workItemFilterFromQuery(
  query: Record<string, string | undefined>,
): WorkItemFilter {
  return {
    assignedTo: query.assignedTo === 'all' ? 'all' : 'me',
    state: cleanQuery(query.state),
    area: cleanQuery(query.area),
    iteration: cleanQuery(query.iteration),
    tag: cleanQuery(query.tag),
  };
}

export interface RepoControllerDeps {
  repos: RepoService;
  repositoryContexts: RepositoryContextCoordinator;
  repoInsights: RepoInsightsService;
  /** Clones or attaches an existing checkout, yielding a create input. */
  provision: (input: ProvisionRepoInput) => Promise<CreateRepositoryInput>;
  /** Background clones started from the Add repository dialog. */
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
  /** Lists the comments for one Azure DevOps work item. */
  listRepoWorkItemComments: (
    repoId: string,
    workItemId: number,
  ) => Promise<string[]>;
  /** Lists the open issues of a repository (GitHub repositories only). */
  listRepoIssues: (repoId: string, filter: IssueFilter) => Promise<RemoteIssue[]>;
  /** Lists a repo's pull requests and turns one into a review feature. */
  prFeatures: PrFeatureService;
}

/**
 * Routes for the repository layer: the saved repositories the workspace is
 * organized around, plus the provider-backed lists the user picks from.
 */
export function createRepoRoutes(deps: RepoControllerDeps): Route[] {
  return [
    {
      method: 'post',
      path: '/repos/clone-jobs',
      handler: async (req) => ({ status: 202, body: deps.cloneJobs.start(parseInput(cloneRepoSchema, req.body)) }),
    },
    {
      method: 'get',
      path: '/repos/clone-jobs',
      handler: () => ({ status: 200, body: deps.cloneJobs.list() }),
    },
    {
      method: 'get',
      path: '/repos/clone-jobs/:id',
      handler: (req) => ({ status: 200, body: deps.cloneJobs.get(req.params.id) }),
    },
    {
      method: 'get',
      path: '/repos',
      handler: () => ({ status: 200, body: deps.repos.list() }),
    },
    {
      method: 'post',
      path: '/repos',
      handler: async (req) => {
        const input = parseInput(createRepoSchema, req.body);
        const createInput = await deps.provision(input);
        const repository = deps.repos.create(createInput);
        deps.repositoryContexts.initialize(repository.id);
        return { status: 201, body: repository };
      },
    },
    {
      method: 'post',
      path: '/repos/:id/reprovision',
      handler: async (req) => {
        const { localPath, mode } = parseInput(reprovisionRepoSchema, req.body);
        const existing = deps.repos.get(req.params.id);
        const createInput = await deps.provision({
          provider: existing.provider,
          remoteUrl: existing.remoteUrl,
          name: existing.name,
          defaultBranch: existing.defaultBranch,
          localPath,
          mode,
        });
        const repository = deps.repos.updateLocalPath({
          ...createInput,
          id: existing.id,
        });
        return { status: 200, body: repository };
      },
    },
    {
      method: 'get',
      path: '/repos/:id/context',
      handler: async (req) => ({
        status: 200,
        body: await deps.repositoryContexts.load(req.params.id),
      }),
    },
    {
      method: 'get',
      path: '/repos/:id/insights',
      handler: async (req) => ({
        status: 200,
        body: await deps.repoInsights.load(req.params.id, {
          refresh: req.query.refresh === 'true',
        }),
      }),
    },
    {
      method: 'get',
      path: '/repos/:id/insights/file',
      handler: async (req) => {
        const path = typeof req.query.path === 'string' ? req.query.path : '';
        return {
          status: 200,
          body: await deps.repoInsights.readDefinition(req.params.id, path),
        };
      },
    },
    {
      method: 'post',
      path: '/repos/:id/context/refresh',
      handler: (req) => {
        parseInput(refreshContextSchema, req.body);
        return {
          status: 202,
          body: deps.repositoryContexts.refresh(req.params.id),
        };
      },
    },
    {
      method: 'delete',
      path: '/repos/:id',
      handler: (req) => {
        deps.repos.remove(req.params.id);
        deps.repositoryContexts.remove(req.params.id);
        return { status: 200, body: { id: req.params.id } };
      },
    },
    {
      method: 'get',
      path: '/providers/github/repos',
      handler: async () => ({
        status: 200,
        body: await deps.listGithubRepos(),
      }),
    },
    {
      method: 'get',
      path: '/providers/azure-devops/repos',
      handler: async (req) => {
        const org = typeof req.query.org === 'string' ? req.query.org : '';
        return { status: 200, body: await deps.listAzureRepos(org) };
      },
    },
    {
      method: 'get',
      path: '/repos/:id/pulls',
      handler: async (req) => {
        const raw = req.query.filter;
        const filter =
          raw === 'mine' || raw === 'assigned' ? raw : 'all';
        return {
          status: 200,
          body: await deps.prFeatures.listPulls(req.params.id, filter),
        };
      },
    },
    {
      method: 'get',
      path: '/repos/:id/work-items',
      handler: async (req) => ({
        status: 200,
        body: await deps.listRepoWorkItems(
          req.params.id,
          workItemFilterFromQuery(req.query),
        ),
      }),
    },
    {
      method: 'get',
      path: '/repos/:id/work-items/:wid/comments',
      handler: async (req) => ({
        status: 200,
        body: await deps.listRepoWorkItemComments(
          req.params.id,
          Number(req.params.wid),
        ),
      }),
    },
    {
      method: 'get',
      path: '/repos/:id/issues',
      handler: async (req) => {
        const raw = req.query.filter;
        const filter: IssueFilter =
          raw === 'mine' || raw === 'assigned' ? raw : 'all';
        return {
          status: 200,
          body: await deps.listRepoIssues(req.params.id, filter),
        };
      },
    },
    {
      method: 'post',
      path: '/repos/:id/pulls',
      handler: async (req) => {
        const input = parsePrImportInput(req.body);
        const result = await deps.prFeatures.createFromPull(
          req.params.id,
          input.number,
          input.parentFeatureId ?? null,
          input.parentGroupId ?? null,
          undefined,
          { autoReview: input.autoReview, reviewOptions: input.reviewOptions },
        );
        return {
          status: 201,
          body: { ...result.feature, alreadyImported: result.alreadyImported },
        };
      },
    },
  ];
}
