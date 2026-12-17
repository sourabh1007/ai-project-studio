import { describe, expect, it } from 'vitest';
import { evaluateAgentGrowth, type AgentGrowthInput } from './agent-capacity.js';

const base: AgentGrowthInput = {
  freeMemoryMb: 8_000, minFreeMemoryMb: 768, sessionMemoryMb: 400, startingSessions: 0, cpuBusy: false,
  warmProcesses: 4, maxWarmProcesses: 12, reservedDeficit: 0, agentSessions: 2,
};

describe('evaluateAgentGrowth', () => {
  it('allows growth with spare memory, slots and CPU', () => {
    expect(evaluateAgentGrowth(base)).toEqual({ ok: true });
    expect(evaluateAgentGrowth({ ...base, freeMemoryMb: null })).toEqual({ ok: true });
  });

  it('keeps warm slots for IDE reserve sessions that have not started', () => {
    const decision = evaluateAgentGrowth({ ...base, warmProcesses: 10, reservedDeficit: 2 });
    expect(decision).toMatchObject({ ok: false, kind: 'process-limit' });
    expect(decision.ok === false && decision.reason).toContain('2 held for IDE background jobs');
    expect(decision.ok === false && decision.actions[1]).toContain('limit to 2');
    const full = evaluateAgentGrowth({ ...base, warmProcesses: 12, agentSessions: 0 });
    expect(full.ok === false && full.reason).toBe('All 12 warm process slots are in use.');
    expect(full.ok === false && full.actions[1]).toContain('limit to 1');
  });

  it('refuses growth that would dip below the memory reserve and says how much to free', () => {
    const decision = evaluateAgentGrowth({ ...base, freeMemoryMb: 1_000 });
    expect(decision).toMatchObject({ ok: false, kind: 'memory' });
    expect(decision.ok === false && decision.actions[0]).toContain('free about 168 MB');
    expect(evaluateAgentGrowth({ ...base, freeMemoryMb: 1_168 })).toEqual({ ok: true });
  });

  it('counts sessions still starting against free memory', () => {
    const decision = evaluateAgentGrowth({ ...base, freeMemoryMb: 1_800, startingSessions: 2 });
    expect(decision).toMatchObject({ ok: false, kind: 'memory' });
    expect(decision.ok === false && decision.reason).toContain('plus 2 still starting');
    expect(evaluateAgentGrowth({ ...base, freeMemoryMb: 1_800, startingSessions: 1 })).toEqual({ ok: true });
  });

  it('waits while the CPU is saturated', () => {
    expect(evaluateAgentGrowth({ ...base, cpuBusy: true })).toMatchObject({ ok: false, kind: 'cpu' });
  });
});
