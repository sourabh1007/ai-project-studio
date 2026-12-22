import { z } from 'zod';

export const MEETINGS_NAMESPACE = 'meetings';
export const meetingsConfigSchema = z.object({
  /** Default for the persisted opt-in; meeting tracking is off until the user enables it. */
  enabled: z.boolean(),
  /** Background tick; each tick does a bounded slice of calendar, WorkIQ, summary and task work. */
  pollMs: z.number().int().min(15_000).max(3_600_000),
  /** Shortest gap between two calendar listings (Sync now bypasses it). */
  syncIntervalMs: z.number().int().min(60_000).max(86_400_000),
  /** First import window; later passes are incremental. */
  lookbackDays: z.number().int().min(1).max(90),
  /** Calendar listing window size; truncated windows are split further. */
  windowDays: z.number().int().min(1).max(14),
  /** Each MCP request (calendar, attendance, transcript, insights, identity). */
  callTimeoutMs: z.number().int().min(5_000).max(300_000),
  /** Larger transcripts are skipped rather than partially counted. */
  maxTranscriptChars: z.number().int().min(10_000).max(2_000_000),
  /** Most meetings probed for attendance/transcript/insights in one pass. */
  maxProbesPerPass: z.number().int().min(1).max(500),
  /** Probing stops starting new meetings after this long in one pass (calls take ~0.2–20 s). */
  probeBudgetMs: z.number().int().min(5_000).max(1_800_000),
  /** Pause between two probed meetings; Agency's upstream starts failing on bursts. */
  probeGapMs: z.number().int().min(0).max(60_000),
  /** Probes of one meeting that may hit transient errors before it is given up (retried with backoff). */
  maxProbeErrors: z.number().int().min(1).max(20),
  /** Ask M365 Copilot (WorkIQ) for estimates when exact data is unavailable. */
  workiqEnabled: z.boolean(),
  workiqTimeoutMs: z.number().int().min(10_000).max(600_000),
  /** Minimum gap between two WorkIQ asks once caught up. */
  workiqGapMs: z.number().int().min(0).max(86_400_000),
  /** Shorter gap while a day has never been asked (the first import and new days). */
  workiqImportGapMs: z.number().int().min(0).max(86_400_000),
  /** First retry delay after a failed pass or day; doubles up to maxRetryMs. */
  retryMs: z.number().int().min(10_000).max(3_600_000),
  maxRetryMs: z.number().int().min(10_000).max(86_400_000),
  /** One tool-free AI turn summarizing my transcript lines into topics/contributions. */
  summaryEnabled: z.boolean(),
  summaryTimeoutMs: z.number().int().min(10_000).max(600_000),
  /** Character budget of transcript excerpts sent to the summary turn. */
  summaryMaxChars: z.number().int().min(1_000).max(60_000),
});
export type MeetingsConfig = z.infer<typeof meetingsConfigSchema>;
export const meetingsDefaults: MeetingsConfig = {
  enabled: false, pollMs: 60_000, syncIntervalMs: 1_800_000, lookbackDays: 30, windowDays: 7,
  callTimeoutMs: 60_000, maxTranscriptChars: 400_000, maxProbesPerPass: 200, probeBudgetMs: 120_000, probeGapMs: 500, maxProbeErrors: 5,
  workiqEnabled: true, workiqTimeoutMs: 120_000, workiqGapMs: 120_000, workiqImportGapMs: 20_000,
  retryMs: 300_000, maxRetryMs: 3_600_000,
  summaryEnabled: true, summaryTimeoutMs: 180_000, summaryMaxChars: 12_000,
};
