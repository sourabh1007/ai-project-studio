import { z } from 'zod';
import { optionalCommandArgsSchema } from '../provider/command-options.js';

/**
 * Configuration for the shared meta-session runner: the reusable "invoke the
 * CLI headlessly as AI" mechanism factored out so every AI feature (summaries,
 * task plans, …) drives it the same, config-driven way.
 */
export const META_NAMESPACE = 'meta';

export const metaConfigSchema = z.object({
  monitoringHistoryPoints: z.number().int().min(2).max(600).default(600),
  monitoringHistoryMs: z.number().int().min(60000).max(86400000).default(3600000),
  /** Provider used to run meta AI sessions. */
  providerId: z.string().min(1),
  /** Model used for meta sessions (may be 'auto'). */
  model: z.string().min(1),
  /** Candidate JSON keys to read the assistant's text from CLI JSON output. */
  responseTextKeys: z.array(z.string().min(1)).min(1),
  /**
   * Hard ceiling (ms) for a single metasession. If the provider CLI has not
   * finished within this window it is killed and the run fails, so a stalled
   * session never hangs the caller (e.g. a PR review step) indefinitely.
   */
  timeoutMs: z.number().int().positive(),
  /**
   * The warm ACP metasession pool. When enabled, every meta AI turn leases a
   * live `copilot --acp` session from this one shared pool instead of
   * cold-spawning a CLI process per request, so the heavy startup (MCP proxies
   * + auth) is paid once and IDE-wide AI responses (PR review, review board,
   * summaries, …) are fast.
   *
   * There is deliberately a single pool: every AI feature draws from the same
   * warm capacity, so the only thing to tune is how many sessions to keep
   * ready. The cold `metaRunner` remains the automatic fallback while the pool
   * is still warming or when a warm turn fails before any prompt was
   * dispatched. Once a warm prompt may already have executed, its failure is
   * surfaced instead of retried cold.
   */
  warmPool: z.object({
    /** Whether the warm pool is used (cold path remains the fallback). */
    enabled: z.boolean(),
    /** Absolute path to the copilot executable driving the ACP process. */
    executable: z.string().min(1),
    extraArgs: optionalCommandArgsSchema.optional(),
    modelCatalogExtraArgs: optionalCommandArgsSchema.optional(),
    /** Timeout (ms) for the one-time ACP `initialize` handshake. */
    initializeTimeoutMs: z.number().int().positive(),
    /** Timeout (ms) for a single warm turn (session/new + session/prompt). */
    turnTimeoutMs: z.number().int().positive(),
    /**
     * Rolling window (ms) over which peak concurrency is measured to suggest a
     * warm size. A longer window smooths spikes; a shorter one reacts faster
     * to a change in load.
     */
    demandWindowMs: z.number().int().positive(),
    /** Upper bound for a telemetry-suggested warm size. */
    maxSuggestedSize: z.number().int().positive(),
    /**
     * Most warm sessions the agent pool may keep ready. A ceiling, not a
     * guarantee: sessions are only added while resources allow.
     */
    size: z.number().int().positive(),
    /**
     * Turns a warm session serves before it is replaced with a fresh process,
     * bounding per-session growth inside the CLI. 0 disables replacement.
     * Optional so saved configurations that predate it stay valid.
     */
    maxTurnsPerSession: z.number().int().nonnegative().optional(),
    /**
     * Warm sessions reserved for the IDE's own background jobs (summaries,
     * tracking, context merges, health checks). They live in a separate pool,
     * so agents never wait behind IDE work and IDE work never takes an agent's
     * session. 0 lets IDE work share the agent pool. Optional so saved
     * configurations that predate it stay valid.
     */
    reservedSize: z.number().int().min(0).max(4).optional(),
    /**
     * Estimated memory (MB) one warm CLI session needs. The agent pool only
     * adds a session while free memory minus this estimate stays above the
     * shared reserve, so {@link size} is a ceiling rather than a guarantee.
     */
    sessionMemoryMb: z.number().int().min(64).max(8192).optional(),
    /**
     * Longest an ordinary IDE/agent request waits for a warm session when none
     * is idle before it runs cold instead (only when nothing was dispatched).
     * 0 disables the separate bound. Warm-only reviews never fall back.
     */
    maxWarmWaitMs: z.number().int().min(0).max(3_600_000).optional(),
    /**
     * Longest any request waits in the warm queue. Execution time (`timeoutMs`)
     * is budgeted separately from when a session is leased.
     */
    maxQueueWaitMs: z.number().int().min(1_000).max(3_600_000).optional(),
  }),
  /**
   * Self-healing for the warm pool (meta/meta-recovery.ts). When sessions fail
   * on credentials, recovery holds new work, refreshes credentials and tries
   * each credential source with one small verification turn; the source that
   * works is remembered per provider so new metasessions start with it.
   */
  recovery: z.object({
    /**
     * Credential the metasession CLI uses: `ide-token` injects the IDE's
     * GitHub (`gh`) token; `provider-default` lets the CLI use its own sign-in
     * (no IDE-injected token); `auto` starts with the remembered source and
     * tries the other before asking the user.
     */
    credentialSource: z.enum(['auto', 'ide-token', 'provider-default']),
    /** Source that last worked, per provider id (the remembered remedy). */
    rememberedSources: z.record(z.string(), z.enum(['ide-token', 'provider-default'])),
    /** Budget for one verification turn (includes waiting for a fresh session). */
    probeTimeoutMs: z.number().int().positive(),
    /** Longest a review waits for an in-progress recovery before failing. */
    waitForRecoveryMs: z.number().int().nonnegative(),
    /** While waiting for the user, recovery is retried automatically this often. */
    retryNeedsActionMs: z.number().int().positive(),
  }).default({
    credentialSource: 'auto', rememberedSources: {}, probeTimeoutMs: 120_000,
    waitForRecoveryMs: 180_000, retryNeedsActionMs: 600_000,
  }),
});

export type MetaConfig = z.infer<typeof metaConfigSchema>;

export const metaDefaults: MetaConfig = {
  monitoringHistoryPoints: 600, monitoringHistoryMs: 3600000,
  // Keep in sync with the enabled provider(s) in the provider config
  // (Agency by default), mirroring the summarizer defaults.
  providerId: 'agency',
  model: 'auto',
  responseTextKeys: ['response', 'text', 'content', 'message', 'result'],
  // 5 minutes: generous for a real AI turn, but bounded so a wedged CLI
  // surfaces as a failed step instead of an eternal "Analyzing…" spinner.
  timeoutMs: 300_000,
  warmPool: {
    // Warm by default so the IDE's AI responses are fast without a cold spawn
    // per request. Falls back to the cold path automatically while warming.
    enabled: true,
    // Resolved to the real copilot executable at startup in main.ts.
    executable: 'copilot',
    extraArgs: [],
    modelCatalogExtraArgs: [],
    initializeTimeoutMs: 120_000,
    turnTimeoutMs: 300_000,
    // 10-minute window: long enough to capture a burst of parallel AI work
    // (PR review + review board + summaries) without over-reacting to a blip.
    demandWindowMs: 600_000,
    // Never suggest keeping more than 12 warm sessions from telemetry alone.
    maxSuggestedSize: 12,
    // One shared pool of 5 warm sessions serving every AI feature.
    size: 5,
    // Fresh process every 20 turns: cheap, and caps anything a CLI keeps per session.
    maxTurnsPerSession: 20,
    // Two sessions kept for IDE background jobs, apart from the agent pool.
    reservedSize: 2,
    // A warm Copilot CLI with its Node runtime typically settles at 250–400 MB.
    sessionMemoryMb: 400,
    // Ordinary work waits up to 30 s for a busy or booting worker, then runs cold.
    maxWarmWaitMs: 30_000,
    // Warm-only reviews may queue up to 10 minutes; their run time starts at dispatch.
    maxQueueWaitMs: 600_000,
  },
  recovery: {
    credentialSource: 'auto',
    rememberedSources: {},
    // Covers booting a fresh session (MCP proxies + auth) plus one tiny turn.
    probeTimeoutMs: 120_000,
    // A review waits for recovery in progress rather than failing at once.
    waitForRecoveryMs: 180_000,
    // While the user hasn't acted, try again every 10 minutes on its own.
    retryNeedsActionMs: 600_000,
  },
};
