import { z } from 'zod';

/** Configuration for per-session working-change review (diff, accept, revert, commit). */
export const WORKING_CHANGES_NAMESPACE = 'workingChanges';

export const workingChangesConfigSchema = z.object({
  /** Show the Changes panel and serve its API. */
  enabled: z.boolean(),
  /** Read-only git commands (status, diff) stop after this long. */
  gitTimeoutMs: z.number().int().positive(),
  /** Commits run repository hooks, so they get a longer budget. */
  commitTimeoutMs: z.number().int().positive(),
  /** A file diff larger than this is shown as "too large to review here". */
  maxDiffBytes: z.number().int().positive(),
  /** The most changed files listed for one checkout. */
  maxFiles: z.number().int().positive(),
  /** Documents (e.g. .docx) larger than this are not text-extracted. */
  maxDocumentBytes: z.number().int().positive(),
  /** Reverted content kept for Undo, per checkout. */
  maxUndoEntries: z.number().int().positive(),
  /** A status listing is reused for this long, so concurrent views share one git run. */
  statusCacheMs: z.number().int().nonnegative(),
  /** Retries when another git command holds `index.lock`. */
  lockRetries: z.number().int().nonnegative(),
});

export type WorkingChangesConfig = z.infer<typeof workingChangesConfigSchema>;

export const workingChangesDefaults: WorkingChangesConfig = {
  enabled: true,
  gitTimeoutMs: 30_000,
  commitTimeoutMs: 300_000,
  maxDiffBytes: 2 * 1024 * 1024,
  maxFiles: 2000,
  maxDocumentBytes: 10 * 1024 * 1024,
  maxUndoEntries: 50,
  statusCacheMs: 1500,
  lockRetries: 3,
};
