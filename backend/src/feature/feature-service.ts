import { NotFoundError, ValidationError } from '../kernel/error-types.js';
import type { Clock } from '../kernel/clock.js';
import type { IdGenerator } from '../kernel/id-generator.js';
import type {
  Feature,
  CreateFeatureInput,
  MoveFeatureInput,
} from './feature-contract.js';
import type { FeatureRepo } from './feature-repo-port.js';
import { passthroughUnitOfWork, type UnitOfWork } from '../persistence/unit-of-work.js';

export interface FeatureServiceDeps {
  repo: FeatureRepo;
  ids: IdGenerator;
  clock: Clock;
  /** Validates a target repository exists (throws NotFoundError otherwise). */
  repos: { get(id: string): unknown };
  /**
   * Resolves a subcategory group to its owning feature, so a feature moved
   * into a group can inherit the group's feature's repository and be checked
   * for cycles. Returns null when the group does not exist.
   */
  groups: { get(id: string): { featureId: string } | null };
  /** Makes a move and its descendants' repository re-homing one atomic step. */
  unitOfWork?: UnitOfWork;
}

export interface FeatureService {
  create(input: CreateFeatureInput): Feature;
  get(id: string): Feature;
  list(): Feature[];
  attachSummary(id: string, summary: string): Feature;
  rename(id: string, name: string): Feature;
  /**
   * Repoints the feature's session working directory. Used when converting a
   * plain feature into a PR feature: its sessions then run in the PR worktree.
   */
  setCheckoutPath(id: string, checkoutPath: string | null): Feature;
  /** Reorders a feature within, or moves it between, repository groups. */
  moveFeature(input: MoveFeatureInput): void;
  /**
   * Re-homes every descendant (nested features and features inside its groups,
   * recursively) into the feature's repository, so a moved subtree and its
   * usage history appear under the new repository instead of being stranded.
   */
  syncDescendantRepos(id: string): void;
  remove(id: string): void;
}

/** Application service for features: builds records and enforces existence. */
export function createFeatureService(deps: FeatureServiceDeps): FeatureService {
  const requireFeature = (id: string): Feature => {
    const feature = deps.repo.get(id);
    if (!feature) {
      throw new NotFoundError(`Unknown feature: ${id}`);
    }
    return feature;
  };

  const persist = (input: CreateFeatureInput): Feature => {
    const feature: Feature = {
      id: deps.ids.next(),
      name: input.name,
      description: input.description,
      createdAt: deps.clock.isoNow(),
      summary: null,
      repoId: input.repoId ?? null,
      checkoutPath: input.checkoutPath ?? null,
      parentFeatureId: input.parentFeatureId ?? null,
      parentGroupId: input.parentGroupId ?? null,
    };
    deps.repo.create(feature);
    return feature;
  };

  const syncDescendantRepos = (rootId: string): void => {
    const root = requireFeature(rootId);
    const repoId = root.repoId ?? null;
    const children = new Map<string, Feature[]>();
    for (const feature of deps.repo.list()) {
      const owner = feature.parentGroupId
        ? deps.groups.get(feature.parentGroupId)?.featureId ?? null
        : feature.parentFeatureId ?? null;
      if (owner !== null && owner !== feature.id) {
        children.set(owner, [...(children.get(owner) ?? []), feature]);
      }
    }
    const seen = new Set([rootId]);
    const queue = [rootId];
    while (queue.length > 0) {
      for (const child of children.get(queue.shift()!) ?? []) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        queue.push(child.id);
        if ((child.repoId ?? null) !== repoId) {
          deps.repo.updatePlacement(child.id, {
            repoId,
            parentFeatureId: child.parentFeatureId ?? null,
            parentGroupId: child.parentGroupId ?? null,
            orderIndex: child.orderIndex ?? 0,
          });
        }
      }
    }
  };

  const moveFeature = (input: MoveFeatureInput): void => {
    requireFeature(input.id);
    const all = deps.repo.list();
    const byId = new Map(all.map((feature) => [feature.id, feature]));
    const targetParentGroupId = input.targetParentGroupId ?? null;
    let targetParentFeatureId = input.targetParentFeatureId ?? null;
    let targetGroupId: string | null = null;
    let targetRepoId = input.targetRepoId ?? null;
    if (targetParentGroupId !== null) {
      // Placing a feature inside a subcategory group takes precedence over a
      // parent-feature target and clears it (the two are mutually exclusive).
      const group = deps.groups.get(targetParentGroupId);
      if (!group) {
        throw new NotFoundError(`Unknown group: ${targetParentGroupId}`);
      }
      const owner = requireFeature(group.featureId);
      // Reject placing a feature inside a group owned by itself or one of its
      // descendants. Walk up from the group's owning feature following the
      // effective parent (a group's owning feature, else the parent feature);
      // reaching the moved feature means the owner is a descendant of it.
      let cursor: string | null = owner.id;
      while (cursor !== null) {
        if (cursor === input.id) {
          throw new ValidationError(
            'Cannot place a feature inside one of its own subcategories.',
          );
        }
        const current = byId.get(cursor);
        if (!current) {
          break;
        }
        cursor =
          (current.parentGroupId ?? null) !== null
            ? (deps.groups.get(current.parentGroupId!)?.featureId ?? null)
            : (current.parentFeatureId ?? null);
      }
      targetGroupId = targetParentGroupId;
      targetParentFeatureId = null;
      targetRepoId = owner.repoId ?? null;
    } else if (targetParentFeatureId !== null) {
      const parent = requireFeature(targetParentFeatureId);
      // Reject nesting a feature under itself or one of its own descendants,
      // which would orphan a cycle. Walk up from the intended parent: if we
      // reach the feature being moved, the parent is a descendant of it.
      let cursor: string | null = targetParentFeatureId;
      while (cursor !== null) {
        if (cursor === input.id) {
          throw new ValidationError(
            'Cannot nest a feature inside itself or one of its descendants.',
          );
        }
        cursor = byId.get(cursor)!.parentFeatureId ?? null;
      }
      // Nested features live in their parent's repository group.
      targetRepoId = parent.repoId ?? null;
    } else if (targetRepoId !== null) {
      deps.repos.get(targetRepoId);
    }
    const siblings = all
      .filter(
        (feature) =>
          (feature.repoId ?? null) === targetRepoId &&
          (feature.parentFeatureId ?? null) === targetParentFeatureId &&
          (feature.parentGroupId ?? null) === targetGroupId &&
          feature.id !== input.id,
      )
      .sort(
        (left, right) =>
          (left.orderIndex ?? 0) - (right.orderIndex ?? 0) ||
          left.createdAt.localeCompare(right.createdAt) ||
          left.id.localeCompare(right.id),
      );
    const index = Math.max(0, Math.min(input.targetIndex, siblings.length));
    const ordered = [
      ...siblings.slice(0, index),
      { id: input.id },
      ...siblings.slice(index),
    ];
    ordered.forEach((feature, position) => {
      deps.repo.updatePlacement(feature.id, {
        repoId: targetRepoId,
        parentFeatureId: targetParentFeatureId,
        parentGroupId: targetGroupId,
        orderIndex: position,
      });
    });
  };

  return {
    create(input) {
      return persist(input);
    },
    get(id) {
      return requireFeature(id);
    },
    list() {
      return deps.repo.list();
    },
    attachSummary(id, summary) {
      requireFeature(id);
      deps.repo.setSummary(id, summary);
      return requireFeature(id);
    },
    rename(id, name) {
      requireFeature(id);
      deps.repo.rename(id, name);
      return requireFeature(id);
    },
    setCheckoutPath(id, checkoutPath) {
      requireFeature(id);
      deps.repo.setCheckoutPath(id, checkoutPath);
      return requireFeature(id);
    },
    moveFeature(input) {
      (deps.unitOfWork ?? passthroughUnitOfWork).run(() => {
        moveFeature(input);
        syncDescendantRepos(input.id);
      });
    },
    syncDescendantRepos,
    remove(id) {
      requireFeature(id);
      deps.repo.delete(id);
    },
  };
}
