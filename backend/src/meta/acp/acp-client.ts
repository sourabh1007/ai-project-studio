import {
  encodeError,
  encodeNotification,
  encodeRequest,
  encodeResult,
  noticeFromUpdate,
  parseMessage,
  selectPermissionOption,
  sessionIdFromUpdate,
  currentModelOf,
  sessionIdOf,
  stateFromUpdate,
  stopReasonOf,
  textFromUpdate,
  thoughtFromUpdate,
  type AcpAgentRequest,
} from './acp-protocol.js';
import { parseAvailableModels } from '../model-catalog/model-catalog-parser.js';
import type { MetaModelOption } from '../model-catalog/model-catalog-contract.js';

/**
 * The minimal process surface the ACP client drives: a live `copilot --acp`
 * child. Kept as a port so the client is unit-tested against a fake while the
 * real child-process wiring lives in an IO adapter.
 */
export interface AcpProcess {
  /** Writes one newline-terminated JSON-RPC line to the process stdin. */
  write(line: string): void;
  /** Registers a handler for each complete stdout line. */
  onLine(handler: (line: string) => void): void;
  /** Registers a handler invoked once when the process exits. */
  onExit(handler: (code: number | null) => void): void;
  /** Most recent bounded/sanitized stderr diagnostic, when available. */
  diagnostic?(): string | null;
  /** Terminates the process. */
  kill(): void;
}

export interface AcpClientConfig {
  noTools?: boolean;
  /** Initialize native session/MCP state before advertising an idle worker. */
  warmCwd?: string;
  /** Timeout (ms) for the one-time `initialize` handshake. */
  initializeTimeoutMs: number;
  /** Timeout (ms) for a single `session/new` or `session/prompt` request. */
  turnTimeoutMs: number;
  /** Grace period (ms) to wait for cancellation before killing the process. */
  cancelGraceMs?: number;
  /**
   * Receives the models each new session really offers (`session/new`), so the
   * selectable catalog follows the live CLI instead of a static guess.
   */
  onModels?: (models: MetaModelOption[]) => void;
}

/** Token accounting reported by a completed turn, when present. */
export interface AcpUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface AcpTurnRequest {
  model?: string;
  /** Strict review deadline includes both queueing and model execution. */
  hardDeadlineAt?: number;
  onExecutionPhase?: (phase: 'admission' | 'preparing' | 'dispatched') => void;
  /** The full prompt text; delivered inline (ACP has no argv length limit). */
  prompt: string;
  /** Working directory for the session. */
  cwd?: string;
  /** Internal absolute deadline (epoch ms) carried across ACP stages. */
  deadlineAt?: number;
  /** Pool callback fired once the turn really begins running. */
  onStart?: () => void;
  /** Provider identity becomes available before the first billable prompt. */
  onSession?: (sessionId: string) => void;
  /** Overall turn timeout budget used to build deadline-based errors. */
  timeoutMs?: number;
  /** Optional cancellation signal observed by the warm-pool wrapper. */
  signal?: AbortSignal;
  /** Invoked with each streamed assistant text chunk as the turn runs. */
  onActivity?: (text: string) => void;
  /**
   * Invoked with discrete, already-formatted progress lines that are NOT part
   * of the returned response text — buffered agent "thinking" lines and tool
   * calls (file reads/writes, commands). Lets the UI show what the agent is
   * doing during phases (like planning) that emit little or no prose.
   */
  onNotice?: (line: string) => void;
}

export interface AcpTurnResult {
  text: string;
  sessionId: string;
  stopReason: string | null;
  usage: AcpUsage | null;
  /**
   * Set when the requested model was not available in this session, so the
   * turn ran on the session's own model instead (null when that model is unknown).
   */
  modelFallback?: { requested: string; used: string | null };
  /** Pool generation of the session that served the turn (set by the warm pool). */
  poolGeneration?: number;
}

/** The CLI rejected a model id for this session (it is not in the session's model list). */
const INVALID_MODEL = /invalid model ?id|not one of this session's models/i;

export class AcpRequestError extends Error {
  readonly method: string;
  readonly allowFallbackToCold: boolean;

  constructor(
    message: string,
    options: { method: string; allowFallbackToCold: boolean; cause?: unknown },
  ) {
    super(message, { cause: options.cause });
    this.name = 'AcpRequestError';
    this.method = options.method;
    this.allowFallbackToCold = options.allowFallbackToCold;
  }
}

interface Pending {
  method: string;
  allowFallbackToCold: boolean;
  resolve: (result: Record<string, unknown> | null) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ActiveTurn {
  generation: number;
  sessionId: string;
  requestId: number | null;
  text: string;
  /** Buffers `agent_thought_chunk` text into whole lines for `onNotice`. */
  thought: string;
  acceptingActivity: boolean;
  onActivity?: (text: string) => void;
  onNotice?: (line: string) => void;
}

interface Disposal {
  generation: number;
  sessionId: string;
  requestId: number | null;
  timer: ReturnType<typeof setTimeout> | null;
}

const DEFAULT_CANCEL_GRACE_MS = 1_000;

/** Bounds on retained non-protocol stdout: enough to diagnose, never a leak. */
const MAX_UNPARSED_LINES = 5;
/**
 * Requests whose error reply leaves the process healthy (the agent answered
 * normally, it just refused this session or model). The client stays reusable,
 * so a configuration problem fails the turn instead of destroying the worker.
 */
const RECOVERABLE_METHODS = new Set(['session/new', 'session/set_model']);
const MAX_UNPARSED_LINE_CHARACTERS = 200;
const MAX_UNPARSED_CHARACTERS = 1_000;

function remainingTimeout(deadlineAt: number | undefined, fallbackMs: number): number {
  if (deadlineAt === undefined) {
    return fallbackMs;
  }
  return Math.max(1, deadlineAt - Date.now());
}

function usageOf(result: Record<string, unknown> | null): AcpUsage | null {
  const usage =
    result && typeof result.usage === 'object' && result.usage !== null
      ? (result.usage as Record<string, unknown>)
      : null;
  if (!usage) {
    return null;
  }
  const input = usage.inputTokens;
  const output = usage.outputTokens;
  if (typeof input !== 'number' || typeof output !== 'number') {
    return null;
  }
  return { inputTokens: input, outputTokens: output };
}

/**
 * Drives one live `copilot --acp` process over JSON-RPC. The process boots once
 * via {@link AcpClient.initialize}; thereafter every {@link AcpClient.runTurn}
 * creates a fresh session and submits a single prompt, resolving when the
 * agent's `session/prompt` response arrives — so the heavy CLI startup is paid
 * once and each turn is cheap. A client serves one turn at a time (the pool
 * leases it exclusively), so a single in-flight turn accumulates streamed text.
 */
export class AcpClient {
  private nextId = 1;
  private turnGeneration = 0;
  private readonly pending = new Map<number, Pending>();
  private active: ActiveTurn | null = null;
  private disposal: Disposal | null = null;
  private dead: Error | null = null;
  private reusableState = true;
  private exitHandlers: (() => void)[] = [];
  /** True once any valid ACP message has been read from this process. */
  private spokeProtocol = false;
  /** Bounded tail of stdout lines that were not ACP messages. */
  private unparsed: string[] = [];
  private unparsedCharacters = 0;
  private prepared: { cwd: string; result: Record<string, unknown> } | null = null;

  constructor(
    private readonly process: AcpProcess,
    private readonly config: AcpClientConfig,
  ) {
    this.process.onLine((line) => this.handleLine(line));
    this.process.onExit((code) => this.handleExit(code));
  }

  /** True until the underlying process has exited. */
  get alive(): boolean {
    return this.dead === null;
  }

  /** True while the client may safely be leased for another warm turn. */
  get reusable(): boolean {
    return this.reusableState && this.disposal === null && this.dead === null;
  }

  /** Why the process ended (exit code and the CLI's last diagnostics), once it has. */
  get exitReason(): string | undefined {
    return this.dead?.message;
  }

  /** Registers a callback fired when the process exits (for pool replenish). */
  onExit(handler: () => void): void {
    this.exitHandlers.push(handler);
  }

  /** Performs the one-time ACP handshake; must resolve before any turn. */
  async initialize(): Promise<void> {
    await this.request(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
        },
      },
      this.config.initializeTimeoutMs,
      { allowFallbackToCold: true, onTimeout: () => this.dispose() },
    );
    if (this.config.warmCwd !== undefined) {
      const result = await this.newSession(this.config.warmCwd);
      if (!result || !sessionIdOf(result)) {
        this.dispose();
        throw new AcpRequestError('ACP warm session/new returned no session id', {
          method: 'session/new', allowFallbackToCold: true,
        });
      }
      this.prepared = { cwd: this.config.warmCwd, result };
    }
  }

  /**
   * Creates a fresh ACP session and returns the raw `session/new` result. The
   * result carries not only the new session id but the CLI's advertised model
   * catalog (`models.availableModels`), which the model-catalog probe reads.
   */
  async newSession(cwd?: string): Promise<Record<string, unknown> | null> {
    return this.reportModels(await this.request(
      'session/new',
      { cwd, mcpServers: [] },
      this.config.turnTimeoutMs,
      { allowFallbackToCold: true, onTimeout: () => this.dispose() },
    ));
  }

  private reportModels(result: Record<string, unknown> | null): Record<string, unknown> | null {
    const models = parseAvailableModels(result);
    if (models.length > 0) this.config.onModels?.(models);
    return result;
  }

  /** Runs a single prompt as a fresh session and returns its response text. */
  async runTurn(request: AcpTurnRequest): Promise<AcpTurnResult> {
    const prepared = this.prepared;
    this.prepared = null;
    const created = prepared && prepared.cwd === request.cwd ? prepared.result : this.reportModels(await this.request(
      'session/new',
      { cwd: request.cwd, mcpServers: [] },
      remainingTimeout(request.deadlineAt, this.config.turnTimeoutMs),
      { allowFallbackToCold: true, onTimeout: () => this.dispose() },
    ));
    const sessionId = sessionIdOf(created);
    if (!sessionId) {
      this.dispose();
      throw new AcpRequestError('ACP session/new returned no session id', {
        method: 'session/new',
        allowFallbackToCold: true,
      });
    }
    let modelFallback: AcpTurnResult['modelFallback'];
    if (request.model && request.model !== 'auto') {
      // A model this session does not offer (retired, or excluded by a managed
      // policy) would fail every turn; run on the session's own model instead.
      const offered = parseAvailableModels(created).map((option) => option.id);
      const usable = offered.length === 0 || offered.includes(request.model);
      try {
        if (!usable) throw new Error('not one of this session\'s models');
        await this.request('session/set_model', { sessionId, modelId: request.model },
          remainingTimeout(request.deadlineAt, this.config.turnTimeoutMs),
          { allowFallbackToCold: true, onTimeout: () => this.dispose() });
      } catch (error) {
        // Both sources are Errors: the unlisted-model check above and a rejected request.
        if (!INVALID_MODEL.test((error as Error).message)) throw error;
        modelFallback = { requested: request.model, used: currentModelOf(created) };
        request.onNotice?.(`⚠️ Model ${request.model} is not available in this CLI session; using ${modelFallback.used ?? 'its default model'} instead.`);
      }
    }
    const turn: ActiveTurn = {
      generation: ++this.turnGeneration,
      sessionId,
      requestId: null,
      text: '',
      thought: '',
      acceptingActivity: true,
      onActivity: request.onActivity,
      onNotice: request.onNotice,
    };
    this.active = turn;
    try {
      request.onSession?.(sessionId);
      const result = await this.request(
        'session/prompt',
        {
          sessionId,
          prompt: [{ type: 'text', text: request.prompt }],
        },
        remainingTimeout(request.deadlineAt, this.config.turnTimeoutMs),
        {
          allowFallbackToCold: false,
          onDispatch: (id) => {
            turn.requestId = id;
            request.onExecutionPhase?.('dispatched');
          },
          onTimeout: () => this.disposeTurn(turn),
        },
      );
      const tail = turn.thought.trim();
      if (tail.length > 0) {
        turn.onNotice?.(`🤔 ${tail}`);
        turn.thought = '';
      }
      return {
        text: turn.text,
        sessionId,
        stopReason: stopReasonOf(result),
        usage: usageOf(result),
        ...(modelFallback ? { modelFallback } : {}),
      };
    } finally {
      if (this.active?.generation === turn.generation) {
        this.active = null;
      }
    }
  }

  /** Kills the process; pending requests reject via the exit handler. */
  kill(): void {
    this.reusableState = false;
    this.process.kill();
  }

  /** Cancels/kills the process so it cannot be reused for another warm turn. */
  dispose(): void {
    this.reusableState = false;
    if (this.dead || this.disposal) {
      return;
    }
    const active = this.active;
    if (active) {
      this.disposeTurn(active);
      return;
    }
    this.process.kill();
  }

  private request(
    method: string,
    params: unknown,
    timeoutMs: number,
    options: {
      allowFallbackToCold: boolean;
      onDispatch?: (id: number) => void;
      onTimeout?: () => void;
    },
  ): Promise<Record<string, unknown> | null> {
    if (this.dead) {
      return Promise.reject(this.dead);
    }
    if (!this.reusableState || this.disposal) {
      return Promise.reject(new Error('ACP client is not reusable'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        options.onTimeout?.();
        reject(
          this.requestError(
            `ACP ${method} timed out after ${timeoutMs}ms${this.diagnosticSuffix()}`,
            method,
            options.allowFallbackToCold,
          ),
        );
      }, timeoutMs);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }
      this.pending.set(id, {
        method,
        allowFallbackToCold: options.allowFallbackToCold,
        resolve,
        reject,
        timer,
      });
      options.onDispatch?.(id);
      try {
        this.process.write(encodeRequest(id, method, params));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        this.dispose();
        reject(
          this.requestError(
            `ACP ${method} could not be written${this.diagnosticSuffix()}`,
            method,
            options.allowFallbackToCold,
            error,
          ),
        );
      }
    });
  }

  /**
   * Answers an agent-initiated request so the agent never blocks on us. The
   * agent sends `session/request_permission` before a tool call that needs
   * approval (e.g. writing a file); we auto-grant it so New Task's autonomous
   * planning/implementation proceeds unattended, surfacing the decision on the
   * live activity channel. Any other client request is refused decisively with
   * a JSON-RPC "method not found" rather than being dropped, which would hang
   * the turn. Never throws: a failed write just means the agent already exited.
   */
  private handleAgentRequest(message: AcpAgentRequest): void {
    if (this.dead) {
      return;
    }
    try {
      if (message.method === 'session/request_permission') {
        const optionId = this.config.noTools ? null : selectPermissionOption(message.params);
        const result = optionId
          ? { outcome: { outcome: 'selected', optionId } }
          : { outcome: { outcome: 'cancelled' } };
        this.active?.onNotice?.(
          optionId ? '🔓 Auto-approved a tool request' : '🔒 Declined a tool request',
        );
        this.process.write(encodeResult(message.id, result));
        return;
      }
      this.process.write(
        encodeError(
          message.id,
          -32601,
          `Unsupported client method: ${message.method}`,
        ),
      );
    } catch {
      // The process exited between reading its request and our reply; the exit
      // handler already fails any in-flight turn, so there is nothing to do.
    }
  }

  private handleLine(line: string): void {
    const message = parseMessage(line);
    if (!message) {
      this.recordUnparsedLine(line);
      return;
    }
    this.spokeProtocol = true;
    this.unparsed = [];
    this.unparsedCharacters = 0;
    if (message.kind === 'request') {
      this.handleAgentRequest(message);
      return;
    }
    if (message.kind === 'notification') {
      if (message.method === 'session/update') {
        const sessionId = sessionIdFromUpdate(message.params);
        if (
          this.active &&
          sessionId === this.active.sessionId &&
          this.active.acceptingActivity &&
          !(
            this.disposal &&
            this.disposal.generation === this.active.generation &&
            this.disposal.sessionId === sessionId
          )
        ) {
          const text = textFromUpdate(message.params);
          if (text !== null) {
            this.active.text += text;
            this.active.onActivity?.(text);
          }
          if (this.active.onNotice) {
            const thought = thoughtFromUpdate(message.params);
            if (thought !== null) {
              this.active.thought += thought;
              // Split once instead of repeatedly slicing the head (O(n²) in the
              // number of lines) so a thought-heavy warm turn cannot stall the
              // event loop. `split` always yields at least one element, so the
              // trailing partial is the last element and `pop` is defined.
              const thoughtParts = this.active.thought.split('\n');
              this.active.thought = thoughtParts.pop()!;
              for (const part of thoughtParts) {
                const thoughtLine = part.trim();
                if (thoughtLine.length > 0) {
                  this.active.onNotice(`🤔 ${thoughtLine}`);
                }
              }
            }
            const notice = noticeFromUpdate(message.params);
            if (notice !== null) {
              this.active.onNotice(notice);
            }
          }
        }
        const state = stateFromUpdate(message.params);
        if (
          this.disposal &&
          sessionId === this.disposal.sessionId &&
          state &&
          (state.stopReason === 'cancelled' || state.state === 'idle')
        ) {
          this.finishDisposal();
        }
      }
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) {
      if (this.disposal && this.disposal.requestId === message.id) {
        this.finishDisposal();
      }
      return;
    }
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error) {
      if (pending.method === 'session/prompt') {
        const active = this.active;
        if (active && active.requestId === message.id) {
          this.disposeTurn(active);
        } else {
          this.dispose();
        }
      } else if (!RECOVERABLE_METHODS.has(pending.method)) {
        this.dispose();
      }
      pending.reject(
        this.requestError(
          `ACP error ${message.error.code}: ${message.error.message}${this.diagnosticSuffix()}`,
          pending.method,
          pending.allowFallbackToCold,
        ),
      );
      return;
    }
    pending.resolve(message.result);
    if (this.disposal && this.disposal.requestId === message.id) {
      this.finishDisposal();
    }
  }

  private handleExit(code: number | null): void {
    if (this.dead) {
      return;
    }
    this.reusableState = false;
    if (this.disposal?.timer) {
      clearTimeout(this.disposal.timer);
    }
    this.disposal = null;
    const message = `ACP process exited${
      code === null ? '' : ` (exit code ${code})`
    }${this.diagnosticSuffix()}`;
    this.dead = new Error(message);
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(
        this.requestError(message, pending.method, pending.allowFallbackToCold),
      );
    }
    this.pending.clear();
    for (const handler of this.exitHandlers) {
      handler();
    }
  }

  private requestError(
    message: string,
    method: string,
    allowFallbackToCold: boolean,
    cause?: unknown,
  ): AcpRequestError {
    return new AcpRequestError(message, { method, allowFallbackToCold, cause });
  }

  private diagnosticSuffix(): string {
    const parts: string[] = [];
    const diagnostic = this.process.diagnostic?.();
    if (diagnostic) parts.push(diagnostic);
    // Non-protocol stdout is the only evidence available when a CLI answers an
    // auth prompt, prints an upgrade banner or crashes instead of speaking ACP.
    // Without it the turn just reports a timeout and the real cause is lost.
    if (this.unparsed.length > 0) {
      parts.push(`unexpected output: ${this.unparsed.join(' / ')}`);
    }
    return parts.length > 0 ? `: ${parts.join('; ')}` : '';
  }

  /**
   * Keeps a bounded tail of stdout that was not an ACP message, and fails the
   * process fast when it has never spoken ACP at all. A binary that is not an
   * ACP agent (wrong version, an interactive prompt, an error banner) would
   * otherwise hang every request for its full timeout and report nothing
   * actionable. Once a single valid message is seen the process is known to
   * speak the protocol, so later chatter is only ever retained as diagnostics.
   */
  private recordUnparsedLine(line: string): void {
    const trimmed = line.trim();
    if (trimmed.length === 0 || this.dead) {
      return;
    }
    const clipped = trimmed.slice(0, MAX_UNPARSED_LINE_CHARACTERS);
    this.unparsed.push(clipped);
    this.unparsedCharacters += clipped.length;
    while (
      this.unparsed.length > MAX_UNPARSED_LINES ||
      this.unparsedCharacters > MAX_UNPARSED_CHARACTERS
    ) {
      this.unparsedCharacters -= this.unparsed.shift()!.length;
    }
    if (
      !this.spokeProtocol &&
      this.pending.size > 0 &&
      this.unparsed.length >= MAX_UNPARSED_LINES
    ) {
      this.failProtocol();
    }
  }

  /** Fails every in-flight request because the process is not an ACP agent. */
  private failProtocol(): void {
    const message = `ACP process did not speak the protocol${this.diagnosticSuffix()}`;
    this.reusableState = false;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      // Cold fallback is allowed: the prompt itself is fine, this process is not.
      pending.reject(this.requestError(message, pending.method, true));
    }
    this.pending.clear();
    this.dispose();
  }

  private disposeTurn(turn: ActiveTurn): void {
    this.reusableState = false;
    turn.acceptingActivity = false;
    if (this.dead || this.disposal) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    this.disposal = {
      generation: turn.generation,
      sessionId: turn.sessionId,
      requestId: turn.requestId,
      timer,
    };
    try {
      this.process.write(
        encodeNotification('session/cancel', { sessionId: turn.sessionId }),
      );
    } catch {
      this.finishDisposal();
      return;
    }
    timer = setTimeout(() => {
      this.finishDisposal();
    }, this.config.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    this.disposal.timer = timer;
  }

  private finishDisposal(): void {
    if (!this.disposal) {
      return;
    }
    if (this.disposal.timer) {
      clearTimeout(this.disposal.timer);
    }
    this.disposal = null;
    try {
      this.process.kill();
    } catch {
      // Best effort: keep the client quarantined until an actual exit arrives.
    }
  }
}
