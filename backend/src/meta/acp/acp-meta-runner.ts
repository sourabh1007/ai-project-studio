import { ProviderError } from '../../kernel/error-types.js';
import type { MetaRequest, MetaRunResult, MetaRunner } from '../meta-runner.js';
import type { AcpTurnResult } from './acp-client.js';

/** Longest a single streamed activity line may be before it is elided. */
const MAX_ACTIVITY_CHARS = 160;
/** A turn whose whole reply is the CLI's own error line, e.g. "Error: Execution failed: …". */
const CLI_FAILURE = /^Error: Execution failed: ([^\n]{1,2000})$/;

/** The CLI's own error when a turn's whole reply is one, e.g. `Error: Execution failed: 401`. */
export function cliFailureMessage(text: string): string | null {
  return CLI_FAILURE.exec(text.trim())?.[1]?.trim() ?? null;
}

function clip(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length <= MAX_ACTIVITY_CHARS
    ? text
    : `${text.slice(0, MAX_ACTIVITY_CHARS - 1)}…`;
}

/** The subset of the warm pool this adapter drives. */
export interface AcpTurnPool {
  run(
    request: {
      prompt: string;
      model?: string;
      hardDeadlineAt?: number;
      cwd?: string;
      deadlineAt?: number;
      timeoutMs?: number;
      onActivity?: (text: string) => void;
      onNotice?: (line: string) => void;
      onStart?: () => void;
      onSession?: (sessionId: string) => void;
      onExecutionPhase?: (phase: 'admission' | 'preparing' | 'dispatched') => void;
      signal?: AbortSignal;
    },
    context?: { purpose?: string; label?: string; operationId?: string; agentId?: string },
  ): Promise<AcpTurnResult>;
}

interface AcpMetaRunnerDeps {
  pool: AcpTurnPool;
  /**
   * Reports a failure the CLI returned as its reply (`Error: Execution failed: …`)
   * — the turn completed, so the pool never saw it fail.
   */
  onCliFailure?: (message: string, generation: number | undefined) => void;
  /**
   * Reads a completed turn's reply from the provider's own session transcript,
   * for turns whose reply the CLI committed without streaming it over ACP.
   */
  recoverReply?: (providerSessionId: string) => Promise<string | null>;
  /**
   * Mints the session id reported to callers for a warm turn. The ACP path does
   * not write the normal per-session usage file keyed by session id, so this id
   * is a durable bookkeeping handle the app persists alongside the warm result.
   */
  newSessionId: () => string;
  /**
   * Routing purpose this runner's pool serves. Recorded against each warm turn
   * as the "where in the IDE" signal for the session's usage history. A
   * request that carries its own {@link MetaRequest.purpose} overrides it.
   */
  purpose?: string;
  providerId: string;
  defaultModel: () => string;
}

/**
 * Adapts the warm {@link AcpTurnPool} to the {@link MetaRunner.runDetailed}
 * contract so PR review steps can lease a live `copilot --acp` session instead
 * of cold-spawning a CLI per step. The full step prompt is sent inline over
 * stdio (ACP has no argv length limit), so the caller no longer needs the
 * temp-file attachment used by the cold path.
 *
 * Streamed assistant text is buffered into whole lines and forwarded to
 * `onActivity` so the review page keeps showing live progress; any trailing
 * partial line is flushed when the turn completes.
 */
export function createAcpMetaRunner(
  deps: AcpMetaRunnerDeps,
): Pick<MetaRunner, 'runDetailed'> {
  return {
    async runDetailed(request: MetaRequest): Promise<MetaRunResult> {
      const sessionId = deps.newSessionId();

      let buffer = '';
      const emit = request.onActivity;
      const onActivity = emit
        ? (chunk: string): void => {
            buffer += chunk;
            let index = buffer.indexOf('\n');
            while (index !== -1) {
              const line = clip(buffer.slice(0, index));
              if (line.length > 0) {
                emit(`💬 ${line}`);
              }
              buffer = buffer.slice(index + 1);
              index = buffer.indexOf('\n');
            }
          }
        : undefined;

      const phase = request.beginAttempt?.('warm-acp');
      let result: AcpTurnResult;
      try {
        result = await deps.pool.run(
        {
          prompt: request.prompt,
          model: request.model ?? deps.defaultModel(),
          // The request's absolute ceiling bounds queue + execution; the lease
          // wait has its own (earlier) deadline, and execution starts at dispatch.
          hardDeadlineAt: request.deadlineAt,
          cwd: request.cwd,
          deadlineAt: request.queueDeadlineAt ?? request.deadlineAt,
          timeoutMs: request.timeoutMs,
          onActivity,
          onExecutionPhase: phase,
          // Discrete tool-call / thinking lines arrive already formatted, so
          // forward them verbatim (no line buffering) straight to the caller.
          onNotice: emit ? (line: string): void => emit(line) : undefined,
          onSession: (providerSessionId) => request.onStart?.(sessionId, {
            providerId: deps.providerId, transport: 'warm-acp', providerSessionId,
          }),
          signal: request.signal,
        },
        { purpose: request.purpose ?? deps.purpose, label: request.label, operationId: request.operationId,
          ...(request.correlation?.agentId ? { agentId: request.correlation.agentId } : {}) },
        );
      } catch (error) {
        phase?.('failed');
        throw error;
      }
      if (result.text.trim().length === 0 && deps.recoverReply) {
        const recovered = await deps.recoverReply(result.sessionId).catch(() => null);
        if (recovered !== null) {
          result = { ...result, text: recovered };
          emit?.('📄 Reply recovered from the CLI session transcript');
        }
      }
      // The CLI reports its own failures (for example "Auto couldn't pick a
      // model") as the turn's reply. Raise them as provider errors so callers
      // show the real cause instead of failing to parse the text as an answer.
      const message = cliFailureMessage(result.text);
      if (message !== null) {
        phase?.('failed');
        try { deps.onCliFailure?.(message, result.poolGeneration); } catch { /* reporting must not change the error */ }
        throw new ProviderError(`The AI CLI failed: ${message}`);
      }
      phase?.('returned');

      if (emit) {
        const trailing = clip(buffer);
        if (trailing.length > 0) {
          emit(`💬 ${trailing}`);
        }
      }
      const usage = result.usage
        ? {
            inputTokens: result.usage.inputTokens,
            outputTokens: result.usage.outputTokens,
            nanoAiu: null,
            credits: null,
          }
        : {
            inputTokens: null,
            outputTokens: null,
            nanoAiu: null,
            credits: null,
          };
      return {
        text: result.text,
        sessionId,
        transport: 'warm-acp',
        providerId: deps.providerId,
        requestedModel: request.model ?? deps.defaultModel(),
        // The requested model was not offered, so the turn ran on the session's own model.
        resolvedModel: result.modelFallback ? result.modelFallback.used ?? 'session default' : null,
        providerSessionId: result.sessionId,
        usage,
      };
    },
  };
}
