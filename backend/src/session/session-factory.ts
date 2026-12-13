import type { Clock } from '../kernel/clock.js';
import type { IdGenerator } from '../kernel/id-generator.js';
import type { SessionConfig } from './config.js';
import { buildUsageFilePath } from './session-paths.js';
import type {
  Session,
  SessionKind,
  SessionScope,
} from './session-contract.js';

export interface SessionFactoryDeps {
  ids: IdGenerator;
  clock: Clock;
  config: SessionConfig;
}

export interface BuildSessionInput {
  featureId: string;
  provider: string;
  githubAccount?: string;
  requestedModel: string;
  kind: SessionKind;
  scope?: SessionScope;
  prompt: string;
}

export interface SessionFactory {
  build(input: BuildSessionInput): Session;
}

/** Creates fresh Session records in the 'created' state. */
export function createSessionFactory(
  deps: SessionFactoryDeps,
): SessionFactory {
  return {
    build(input) {
      const id = deps.ids.next();
      return {
        id,
        featureId: input.featureId,
        name: null,
        provider: input.provider,
        ...(input.githubAccount ? { githubAccount: input.githubAccount } : {}),
        requestedModel: input.requestedModel,
        resolvedModel: null,
        status: 'created',
        kind: input.kind,
        scope: input.scope ?? 'feature',
        prompt: input.prompt,
        usageFilePath: buildUsageFilePath(deps.config, id),
        createdAt: deps.clock.isoNow(),
        startedAt: null,
        endedAt: null,
        exitCode: null,
      };
    },
  };
}
