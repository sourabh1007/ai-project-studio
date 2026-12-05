import { z } from 'zod';

/** Configuration for letting CLI sessions (the console) drive the IDE. */
export const IDE_CONTROL_NAMESPACE = 'ideControl';

export const ideControlConfigSchema = z.object({
  /** Master switch: when off, every console command is refused. */
  enabled: z.boolean(),
  /** Capability ids the user switched off; they are refused with a clear message. */
  disabledCommands: z.array(z.string()),
  /** Capability ids that always wait for the user's click in the IDE before they run. */
  approvalCommands: z.array(z.string()),
  /** How long (ms) an open IDE window has to acknowledge a command before it is reported unavailable. */
  ackTimeoutMs: z.number().int().positive(),
  /** How long (ms) a command may take, including waiting for the user's approval. */
  responseTimeoutMs: z.number().int().positive(),
});

export type IdeControlConfig = z.infer<typeof ideControlConfigSchema>;

export const ideControlDefaults: IdeControlConfig = {
  enabled: true,
  disabledCommands: [],
  approvalCommands: ['start_review', 'create_planner_task', 'set_metasession_pool_size'],
  ackTimeoutMs: 5_000,
  responseTimeoutMs: 120_000,
};
