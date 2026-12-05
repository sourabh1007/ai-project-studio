import type { Route } from './http-contract.js';
import { ValidationError } from '../kernel/error-types.js';
import { startupAnswersSchema, type StartupAnswer } from '../terminal/startup-answers.js';

export interface StartupAnswersControllerDeps {
  read: () => StartupAnswer[];
  /** Persists the full list; applies to the next startup question. */
  save: (answers: StartupAnswer[]) => StartupAnswer[];
}

/** Remembered answers to CLI startup questions, edited from Settings › Console control. */
export function createStartupAnswersRoutes(deps: StartupAnswersControllerDeps): Route[] {
  return [
    {
      method: 'get',
      path: '/terminal/startup-answers',
      handler: () => ({ status: 200, body: { answers: deps.read() } }),
    },
    {
      method: 'put',
      path: '/terminal/startup-answers',
      handler: (req) => {
        const parsed = startupAnswersSchema.safeParse((req.body as { answers?: unknown } | null)?.answers);
        if (!parsed.success) {
          throw new ValidationError(`Invalid startup answers: ${parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; ')}`);
        }
        const ids = new Set<string>();
        for (const answer of parsed.data) {
          if (ids.has(answer.id)) throw new ValidationError(`Two answers share the id "${answer.id}".`);
          ids.add(answer.id);
          try {
            new RegExp(answer.pattern);
          } catch {
            throw new ValidationError(`"${answer.label || answer.id}" has an invalid pattern: ${answer.pattern}`);
          }
        }
        return { status: 200, body: { answers: deps.save(parsed.data) } };
      },
    },
  ];
}
