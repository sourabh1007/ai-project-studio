import { z } from 'zod';

/**
 * A remembered answer to a CLI startup question (folder trust, "press Enter to
 * continue", a y/N confirmation). When the CLI's output matches `pattern`
 * before it is ready, `keys` are typed for the user so a queued task never
 * stalls on a question nobody is watching.
 */
export const startupAnswerSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().max(120),
  /** Regular expression (source) matched against the CLI's recent output. */
  pattern: z.string().min(1).max(500),
  /** Keys to type. Supports {enter}, {up}, {down}, {tab}, {esc} and literal text. */
  keys: z.string().max(100),
  enabled: z.boolean(),
});

export type StartupAnswer = z.infer<typeof startupAnswerSchema>;

export const startupAnswersSchema = z.array(startupAnswerSchema).max(50);

/** Offered rules, off until the user switches them on. */
export const SUGGESTED_STARTUP_ANSWERS: StartupAnswer[] = [
  { id: 'trust-folder', label: 'Trust the session folder (choose the highlighted "Yes")', pattern: '[Dd]o you trust', keys: '{enter}', enabled: false },
  { id: 'press-enter', label: 'Press Enter to continue', pattern: '[Pp]ress.*[Ee]nter.*continue', keys: '{enter}', enabled: false },
  { id: 'confirm-yes', label: 'Answer "y" to [y/N] confirmations', pattern: '\\[[yY]/[nN]\\]', keys: 'y{enter}', enabled: false },
];

/** At most this many answers are typed per launch, so a looping question cannot be answered forever. */
export const MAX_STARTUP_ANSWERS = 5;

const KEYS: Record<string, string> = {
  enter: '\r', up: '\x1b[A', down: '\x1b[B', tab: '\t', esc: '\x1b', space: ' ',
};

/** Turns `y{enter}` into the bytes a terminal expects. Unknown `{names}` are typed literally. */
export function decodeKeys(keys: string): string {
  return keys.replace(/\{([a-z]+)\}/gi, (whole, name: string) => KEYS[name.toLowerCase()] ?? whole);
}

/** The first enabled answer whose pattern matches the output; invalid patterns never match. */
export function matchStartupAnswer(output: string, answers: readonly StartupAnswer[]): StartupAnswer | null {
  for (const answer of answers) {
    if (!answer.enabled) continue;
    try {
      if (new RegExp(answer.pattern).test(output)) return answer;
    } catch {
      continue;
    }
  }
  return null;
}
