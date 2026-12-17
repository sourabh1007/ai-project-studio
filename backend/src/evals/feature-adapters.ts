import { bugBashAdapters } from './adapters-bug-bash.js';
import { newTaskAdapters } from './adapters-new-task.js';
import { platformAdapters } from './adapters-platform.js';
import { reviewAdapters } from './adapters-review.js';
import type { FeatureAdapter } from './eval-contract.js';

/** Every AI feature the harness must cover; the replay suite fails when one lacks a dataset or adapter. */
export const REQUIRED_EVAL_FEATURES = [
  'settings-explain', 'settings-search', 'prompt-improver',
  'newtask-clarify', 'newtask-plan', 'newtask-refine', 'newtask-live-plan', 'newtask-decompose', 'newtask-review',
  'bugbash-decompose', 'bugbash-generate', 'bugbash-prerequisites', 'bugbash-report', 'bugbash-refine',
  'context-merge', 'feature-task-plan', 'planner-summary',
  'pr-problem-statement', 'pr-file-explain', 'pr-graph-chat',
  'repo-insights', 'repo-context-analysis', 'review-perspectives', 'review-context-discovery', 'session-graph-explain',
  'feature-summary', 'session-summary', 'automation-check', 'planner-tracking', 'self-heal',
  // Agentic tool-work scenarios, scored on their final structured result.
  'newtask-worker', 'bugbash-tester', 'automation-action',
] as const;

export const ALL_FEATURE_ADAPTERS: readonly FeatureAdapter[] = [...platformAdapters, ...newTaskAdapters, ...bugBashAdapters, ...reviewAdapters];

/** Registry of feature id → adapter that drives the feature's production builder/parser. */
export function createFeatureAdapters(list: readonly FeatureAdapter[] = ALL_FEATURE_ADAPTERS): Map<string, FeatureAdapter> {
  const adapters = new Map<string, FeatureAdapter>();
  for (const adapter of list) {
    if (adapters.has(adapter.featureId)) throw new Error(`Duplicate eval adapter ${adapter.featureId}`);
    adapters.set(adapter.featureId, adapter);
  }
  return adapters;
}
