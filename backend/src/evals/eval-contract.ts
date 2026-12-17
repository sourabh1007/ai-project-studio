import { z } from 'zod';

/**
 * Typed schemas for the AI evaluation harness. A dataset is one JSON file per
 * AI feature holding labelled cases; each case carries the feature input, an
 * optional recorded model output (so replay is deterministic) and a list of
 * deterministic expectations ("checks") scored against the production parser's
 * result. See docs/evals.md.
 */

export const EVAL_REPORT_LABEL =
  'AI feature evaluation: replay scores recorded outputs through production builders/parsers; live scores real provider outputs';

const jsonType = z.enum(['string', 'number', 'integer', 'boolean', 'object', 'array', 'null']);
export type JsonType = z.infer<typeof jsonType>;

/** The JSON-Schema subset the shape scorer understands. */
export interface JsonSchemaNode {
  type?: JsonType | JsonType[];
  required?: string[];
  properties?: Record<string, JsonSchemaNode>;
  additionalProperties?: boolean;
  items?: JsonSchemaNode;
  enum?: unknown[];
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
}

const jsonSchemaNode: z.ZodType<JsonSchemaNode> = z.lazy(() => z.object({
  type: z.union([jsonType, z.array(jsonType).min(1)]).optional(),
  required: z.array(z.string()).optional(),
  properties: z.record(jsonSchemaNode).optional(),
  additionalProperties: z.boolean().optional(),
  items: jsonSchemaNode.optional(),
  enum: z.array(z.unknown()).min(1).optional(),
  minItems: z.number().int().nonnegative().optional(),
  maxItems: z.number().int().nonnegative().optional(),
  minLength: z.number().int().nonnegative().optional(),
  maxLength: z.number().int().nonnegative().optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  pattern: z.string().optional(),
}).strict());

const target = z.enum(['value', 'raw', 'prompt']).default('value');
/** Exact-output assertions that only make sense against the fixed recording; skipped in live mode. */
const replayOnly = z.boolean().default(false);
const path = z.string().max(200).optional();

const reviewIssue = z.object({
  id: z.string().min(1),
  blocker: z.boolean(),
  source: z.string().min(1),
  skillIds: z.array(z.string()).default([]),
  requirementIds: z.array(z.string()).default([]),
}).strict();

export const evalCheckSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('json-schema'), replayOnly, target, path, schema: jsonSchemaNode }).strict(),
  z.object({
    type: z.literal('phrases'), replayOnly, target, path,
    required: z.array(z.string().min(1)).default([]),
    forbidden: z.array(z.string().min(1)).default([]),
    caseSensitive: z.boolean().default(false),
  }).strict(),
  z.object({
    type: z.literal('regex'), replayOnly, target, path, pattern: z.string().min(1), flags: z.string().max(6).optional(),
    expect: z.enum(['match', 'no-match']).default('match'),
  }).strict(),
  z.object({
    type: z.literal('length'), replayOnly, target, path,
    min: z.number().int().nonnegative().optional(), max: z.number().int().positive().optional(),
  }).strict(),
  z.object({
    type: z.literal('known-ids'), replayOnly, target, path,
    /** Object field holding the id when `path` resolves to an array of objects. */
    field: z.string().min(1).optional(),
    /** Regex whose first capture group extracts ids from the target text (applied globally). */
    extract: z.string().min(1).optional(),
    allowed: z.array(z.string()),
    minCount: z.number().int().nonnegative().default(0),
  }).strict(),
  z.object({
    type: z.literal('mermaid'), replayOnly, target, path,
    minNodes: z.number().int().positive().default(2), maxNodes: z.number().int().positive().optional(),
  }).strict(),
  z.object({
    type: z.literal('markdown-sections'), replayOnly, target, path,
    sections: z.array(z.string().min(1)).min(1), ordered: z.boolean().default(false),
  }).strict(),
  z.object({
    type: z.literal('labelled-items'), replayOnly, target, path,
    field: z.string().min(1).optional(),
    labels: z.array(z.object({ id: z.string().min(1), keywords: z.array(z.string().min(1)).min(1) }).strict()).min(1),
    minPrecision: z.number().min(0).max(1).default(1),
    minRecall: z.number().min(0).max(1).default(1),
  }).strict(),
  z.object({
    type: z.literal('review-quality'), replayOnly, path,
    capturedFiles: z.array(z.object({ path: z.string().min(1), lines: z.array(z.number().int().positive()) }).strict()),
    skillIds: z.array(z.string()).default([]),
    issues: z.array(reviewIssue),
    /** Parsed finding id (`<perspective>/ai-<index>`) → labelled issue id, or null for a known false positive. */
    labels: z.record(z.string().nullable()).default({}),
    minEvidenceValidity: z.number().min(0).max(1).default(1),
    minBlockerRecall: z.number().min(0).max(1).default(1),
    maxFalsePositives: z.number().int().nonnegative().default(0),
  }).strict(),
  z.object({ type: z.literal('equals'), replayOnly, target, path, value: z.unknown() }).strict(),
  z.object({
    type: z.literal('budget'), replayOnly,
    maxLatencyMs: z.number().positive().optional(),
    maxInputTokens: z.number().int().positive().optional(),
    maxOutputTokens: z.number().int().positive().optional(),
    maxPromptChars: z.number().int().positive().optional(),
  }).strict(),
  z.object({
    type: z.literal('judge'), replayOnly, target, path,
    rubric: z.string().min(1), minScore: z.number().min(0).max(1).default(0.7),
  }).strict(),
  z.object({
    type: z.literal('error'), replayOnly, expected: z.boolean().default(true), includes: z.string().min(1).optional(),
  }).strict(),
]);
export type EvalCheck = z.infer<typeof evalCheckSchema>;
export type EvalCheckType = EvalCheck['type'];

export const recordedOutputSchema = z.object({
  text: z.string(),
  latencyMs: z.number().nonnegative().optional(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  capturedAt: z.string().optional(),
}).strict();
export type RecordedOutput = z.infer<typeof recordedOutputSchema>;

export const evalCaseSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/),
  featureId: z.string().min(1),
  description: z.string().min(1),
  input: z.record(z.unknown()),
  recorded: recordedOutputSchema.optional(),
  /** Synthetic parser edge case (malformed/empty output): replayed only, skipped in live mode. */
  replayOnly,
  checks: z.array(evalCheckSchema).min(1),
}).strict();
export type EvalCase = z.infer<typeof evalCaseSchema>;

export const evalThresholdsSchema = z.object({
  minPassRate: z.number().min(0).max(1).default(1),
  minMeanScore: z.number().min(0).max(1).default(0.9),
  minCases: z.number().int().positive().default(3),
}).strict();
export type EvalThresholds = z.infer<typeof evalThresholdsSchema>;

export const evalDatasetSchema = z.object({
  featureId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  description: z.string().min(1),
  kind: z.enum(['single-turn', 'agentic']).default('single-turn'),
  thresholds: evalThresholdsSchema.default({}),
  cases: z.array(evalCaseSchema).min(1),
}).strict().superRefine((dataset, ctx) => {
  const ids = new Set<string>();
  dataset.cases.forEach((entry, index) => {
    if (entry.featureId !== dataset.featureId) {
      ctx.addIssue({ code: 'custom', path: ['cases', index, 'featureId'], message: 'case featureId must match the dataset' });
    }
    if (ids.has(entry.id)) {
      ctx.addIssue({ code: 'custom', path: ['cases', index, 'id'], message: `duplicate case id ${entry.id}` });
    }
    ids.add(entry.id);
  });
});
export type EvalDataset = z.infer<typeof evalDatasetSchema>;

export type EvalMode = 'replay' | 'live';

/** One AI turn's reply as seen by a feature adapter. */
export interface EvalAiReply {
  text: string;
  latencyMs?: number;
  inputTokens?: number;
  outputTokens?: number;
}

/** The single AI primitive adapters call: replay returns the recording, live calls a provider. */
export type EvalAi = (prompt: string) => Promise<EvalAiReply>;

/**
 * How faithfully an adapter exercises production code:
 * - `production`: imports the feature's real exported prompt builder and parser,
 *   or drives its real service through an injected AI port;
 * - `production-template`: renders the production prompt template/config, but
 *   the final assembly lives somewhere non-importable (e.g. inline in main.ts
 *   or a private service closure) and is mirrored by the adapter.
 */
export type AdapterBinding = 'production' | 'production-template';

export interface FeatureAdapter {
  featureId: string;
  kind: 'single-turn' | 'agentic';
  binding: AdapterBinding;
  /** Runs the feature for one case input and returns its parsed, structured result. */
  run(input: Record<string, unknown>, ai: EvalAi): Promise<unknown>;
}

export interface CheckOutcome {
  type: EvalCheckType;
  passed: boolean;
  skipped: boolean;
  score: number;
  detail: string;
}

export interface CaseResult {
  caseId: string;
  description: string;
  status: 'passed' | 'failed' | 'skipped';
  score: number | null;
  error: string | null;
  skipReason: string | null;
  latencyMs: number | null;
  promptChars: number;
  checks: CheckOutcome[];
}

export interface FeatureResult {
  featureId: string;
  kind: 'single-turn' | 'agentic';
  binding: AdapterBinding | 'missing';
  thresholds: EvalThresholds;
  caseCount: number;
  scored: number;
  passed: number;
  passRate: number | null;
  meanScore: number | null;
  verdict: 'pass' | 'fail' | 'skipped';
  reasons: string[];
  cases: CaseResult[];
}

export interface EvalReport {
  label: typeof EVAL_REPORT_LABEL;
  mode: EvalMode;
  provider: string | null;
  generatedAt: string;
  judge: 'enabled' | 'disabled';
  verdict: 'pass' | 'fail';
  totals: { features: number; cases: number; scored: number; passed: number; failed: number; skipped: number };
  features: FeatureResult[];
}
