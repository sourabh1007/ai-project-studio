import { z } from 'zod';

/** Configuration for a session's Change graph and Code graph views. */
export const SESSION_GRAPHS_NAMESPACE = 'sessionGraphs';

export const sessionGraphsConfigSchema = z.object({
  /** Serve the Change graph and Code graph views. */
  enabled: z.boolean(),
  /** The most project files (.csproj/.fsproj/.vbproj) scanned in one repository. */
  maxProjects: z.number().int().positive(),
  /** How many levels of dependent projects the Code graph follows from a change. */
  maxImpactDepth: z.number().int().positive(),
  /** The most changed type names searched for in dependent projects. */
  maxUsageSymbols: z.number().int().positive(),
  /** The most projects shown in one Code graph; the rest are counted, not drawn. */
  maxImpactNodes: z.number().int().positive(),
  /** A repository's project scan is reused while its project files are unchanged, up to this long. */
  projectCacheMs: z.number().int().nonnegative(),
  /** AI explanations stop after this long. */
  explainTimeoutMs: z.number().int().positive(),
  /** Diff context sent to the AI for one explanation is cut at this many characters. */
  maxPromptChars: z.number().int().positive(),
});

export type SessionGraphsConfig = z.infer<typeof sessionGraphsConfigSchema>;

export const sessionGraphsDefaults: SessionGraphsConfig = {
  enabled: true,
  maxProjects: 20_000,
  maxImpactDepth: 8,
  maxUsageSymbols: 60,
  maxImpactNodes: 60,
  projectCacheMs: 10 * 60_000,
  explainTimeoutMs: 120_000,
  maxPromptChars: 20_000,
};
