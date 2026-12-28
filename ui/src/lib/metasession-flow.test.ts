import { describe, expect, it } from 'vitest';
import { flowModel } from './metasession-flow.js';
import type { MetaHealth, MetaPoolStat, MetaPoolsStatus } from './types.js';

const lane = (extra: Partial<MetaPoolStat> = {}): MetaPoolStat => ({
  size: 2, suggestedSize: 2, live: 2, idle: 2, busy: 0, ready: true, served: 0, sessions: [], ...extra,
});
const admission = (extra: Partial<NonNullable<MetaPoolsStatus['processAdmission']>> = {}) => ({
  processes: 2, warmProcesses: 2, queued: 0, closed: false, maxProcesses: 8, maxWarmProcesses: 6, maxQueued: 10, ...extra,
});
const health = (state: MetaHealth['state'], extra: Partial<MetaHealth> = {}): MetaHealth => ({
  state, since: 0, message: `health ${state}`, actions: [], activeSource: 'ide-token', pinnedSource: 'auto',
  rememberedSource: null, incidents: [], ...extra,
});
const status = (extra: Partial<MetaPoolsStatus> = {}): MetaPoolsStatus => ({ enabled: true, ...extra });

describe('flowModel', () => {
  it('is all off with no status', () => {
    expect(flowModel(null, false, 0)).toEqual({
      tones: { cli: 'off', gate: 'off', ide: 'off', agent: 'off' },
      traffic: { inbound: 0, ide: 0, agent: 0 }, queued: 0, faults: [],
    });
  });

  it('counts traffic per wire and marks serving stages live', () => {
    const model = flowModel(status({
      pool: lane({ busy: 2, waiting: 1 }), reserved: lane({ busy: 0, live: 1 }), processAdmission: admission({ queued: 2 }),
    }), false, 0);
    expect(model.traffic).toEqual({ inbound: 5, ide: 0, agent: 3 });
    expect(model.queued).toBe(3);
    expect(model.tones).toEqual({ cli: 'live', gate: 'live', ide: 'idle', agent: 'live' });
    expect(model.faults).toEqual([]);
  });

  it('is idle without traffic and warns about a lane with nothing running', () => {
    const model = flowModel(status({ reserved: lane({ live: 0, idle: 0 }) }), false, 0);
    expect(model.tones).toEqual({ cli: 'idle', gate: 'idle', ide: 'warn', agent: 'off' });
  });

  it('breaks at the CLI when status fetch fails, before health faults', () => {
    const model = flowModel(status({ health: health('needs-action', { lastFailure: { kind: 'auth', summary: '401', at: 0 } }) }), true, 0);
    expect(model.tones.cli).toBe('fail');
    expect(model.faults.map((f) => [f.title, f.detail, f.action])).toEqual([
      ['Live status unavailable', 'The backend did not answer', 'retry-status'],
      ['Sign-in or access failed', '401', 'health'],
    ]);
  });

  it('asks for a CLI, reports a failed CLI and health warnings', () => {
    const choose = flowModel(status({ availability: { state: 'disabled', providerId: 'copilot', message: 'Pick one', selectionRequired: true } }), false, 0);
    expect(choose.faults).toEqual([{ stage: 'cli', tone: 'fail', title: 'No CLI selected', detail: 'Pick one', action: 'choose-cli' }]);
    const failed = flowModel(status({ availability: { state: 'failed', providerId: 'copilot', message: 'boom' } }), false, 0);
    expect(failed.faults[0]).toMatchObject({ title: 'CLI failed to start', detail: 'boom' });
    const recovering = flowModel(status({ health: health('recovering') }), false, 0);
    expect(recovering.tones.cli).toBe('warn');
    expect(recovering.faults[0]).toMatchObject({ tone: 'warn', title: 'Recovering', detail: 'health recovering' });
    expect(flowModel(status({ health: health('degraded') }), false, 0).faults[0].title).toBe('Degraded');
    expect(flowModel(status({ health: health('healthy') }), false, 0).faults).toEqual([]);
  });

  it('fails a closed gate and warns at the process limit', () => {
    expect(flowModel(status({ processAdmission: admission({ closed: true }) }), false, 0)).toMatchObject({
      tones: { gate: 'fail' }, faults: [{ stage: 'gate', title: 'Process admission closed' }],
    });
    const full = flowModel(status({ processAdmission: admission({ processes: 8, queued: 3 }) }), false, 0);
    expect(full.tones.gate).toBe('warn');
    expect(full.faults[0].detail).toBe('8/8 processes · 3 queued');
    expect(flowModel(status({ processAdmission: admission({ queued: 3 }) }), false, 0).faults).toEqual([]);
  });

  it('lists lane faults, failures first within a stage and upstream first overall', () => {
    const now = 100_000;
    const model = flowModel(status({
      processAdmission: admission({ closed: true }),
      reserved: lane({ waitingForCapacity: true, live: 1, size: 2, held: true }),
      pool: lane({
        capacityLimit: { kind: 'memory', reason: 'Low memory', actions: ['Close apps'], since: 0 },
        waitingForCapacity: true,
        lastRetirement: { sessionId: 's3', reason: 'crashed', at: now - 1000 },
        bootFailure: { sessionId: 's4', message: 'spawn failed', at: 0, consecutive: 3, retryInMs: 200 },
      }),
    }), false, now);
    expect(model.faults.map((f) => `${f.stage}:${f.tone}:${f.title}:${f.detail}`)).toEqual([
      'gate:fail:Process admission closed:No new CLI processes can start',
      'ide:warn:Waiting for a process slot:1/2 running',
      'ide:warn:Paused:Recovery is verifying sessions',
      'agent:fail:s4 failed to start ×3:spawn failed · retry in 1s',
      'agent:warn:Held back by resources:Low memory · Close apps',
      'agent:warn:s3 replaced:crashed',
    ]);
    expect(model.tones).toMatchObject({ ide: 'warn', agent: 'fail' });
  });

  it('names a whole-pool replacement and ignores old ones', () => {
    const now = 10_000_000;
    const recent = flowModel(status({ pool: lane({
      lastRetirement: { sessionId: '*', reason: 'restart', at: now },
      bootFailure: { sessionId: 's1', message: 'x', at: 0, consecutive: 1, retryInMs: 5000 },
    }) }), false, now);
    expect(recent.faults.map((f) => f.title)).toEqual(['s1 failed to start', 'All sessions replaced']);
    expect(recent.faults[0].detail).toBe('x · retry in 5s');
    const old = flowModel(status({ pool: lane({ lastRetirement: { sessionId: 's1', reason: 'old', at: 0 } }) }), false, now);
    expect(old.faults).toEqual([]);
  });
});
