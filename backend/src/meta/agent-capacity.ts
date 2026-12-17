/** Why the agent pool may not add another warm session right now. */
export interface GrowthRefusal {
  kind: 'memory' | 'process-limit' | 'cpu';
  /** One sentence naming the measured shortage. */
  reason: string;
  /** What the user can do about it, most effective first. */
  actions: string[];
}

export type GrowthDecision = { ok: true } | ({ ok: false } & GrowthRefusal);

export interface AgentGrowthInput {
  /** Measured free system memory, or null when it cannot be read. */
  freeMemoryMb: number | null;
  /** Free memory the whole app keeps in reserve. */
  minFreeMemoryMb: number;
  /** Estimated memory one more warm session needs. */
  sessionMemoryMb: number;
  /** Sessions still starting; their memory is not yet visible in the free-memory reading. */
  startingSessions: number;
  /** The machine's CPU is saturated right now. */
  cpuBusy: boolean;
  warmProcesses: number;
  maxWarmProcesses: number;
  /** IDE-reserved sessions not started yet; their slots are never taken by agents. */
  reservedDeficit: number;
  /** Agent sessions running (or starting) now, for the "lower the limit" suggestion. */
  agentSessions: number;
}

/**
 * Decides whether the agent pool may start one more warm session. The saved
 * agent size is only a ceiling: a session is added only when the IDE reserve
 * keeps its slots and enough memory stays free afterwards. Pure, so the
 * thresholds are testable without a machine under load.
 */
export function evaluateAgentGrowth(input: AgentGrowthInput): GrowthDecision {
  const keep = Math.max(1, input.agentSessions);
  const lower = `Lower the agent metasession limit to ${keep} in Settings › Metasessions so the app stops trying to add more.`;
  if (input.warmProcesses + input.reservedDeficit + 1 > input.maxWarmProcesses) {
    return {
      ok: false,
      kind: 'process-limit',
      reason: `All ${input.maxWarmProcesses} warm process slots are in use`
        + (input.reservedDeficit > 0 ? ` (${input.reservedDeficit} held for IDE background jobs).` : '.'),
      actions: [
        `Raise "maxWarmProcesses" (now ${input.maxWarmProcesses}) in Settings › Process admission if the machine has memory to spare.`,
        lower,
      ],
    };
  }
  const pendingMb = input.sessionMemoryMb * (input.startingSessions + 1);
  if (input.freeMemoryMb !== null && input.freeMemoryMb - pendingMb < input.minFreeMemoryMb) {
    const shortBy = input.minFreeMemoryMb + pendingMb - input.freeMemoryMb;
    return {
      ok: false,
      kind: 'memory',
      reason: `Not enough free memory: ${input.freeMemoryMb} MB free, and another metasession needs about `
        + `${input.sessionMemoryMb} MB`
        + (input.startingSessions > 0 ? ` (plus ${input.startingSessions} still starting)` : '')
        + ` while ${input.minFreeMemoryMb} MB stays in reserve.`,
      actions: [
        `Close other apps, browser tabs or unused CLI sessions to free about ${shortBy} MB — new metasessions start automatically once memory is available.`,
        lower,
      ],
    };
  }
  if (input.cpuBusy) {
    return {
      ok: false,
      kind: 'cpu',
      reason: 'The CPU is saturated, so starting another CLI process would slow everything down.',
      actions: [
        'Wait for builds, indexing or other heavy work to finish — scaling resumes automatically.',
        lower,
      ],
    };
  }
  return { ok: true };
}
