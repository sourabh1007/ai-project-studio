import { isRecent } from './metasession-view.js';
import type { MetaPoolStat, MetaPoolsStatus } from './types.js';

/** Stages a metasession request passes through, left to right in the flow diagram. */
export type FlowStage = 'cli' | 'gate' | 'ide' | 'agent';

/** off = not running · idle = ready, no traffic · live = serving · warn = degraded · fail = broken. */
export type FlowTone = 'off' | 'idle' | 'live' | 'warn' | 'fail';

/** Something wrong at one stage of the flow; `fail` breaks the wire into that stage. */
export interface FlowFault {
  stage: FlowStage;
  tone: 'warn' | 'fail';
  title: string;
  detail: string;
  /** What the user can do about it, rendered next to the fault. */
  action?: 'choose-cli' | 'health' | 'retry-status';
}

export interface FlowModel {
  tones: Record<FlowStage, FlowTone>;
  /** Requests on each wire right now (busy turns + queued work). */
  traffic: { inbound: number; ide: number; agent: number };
  queued: number;
  /** Upstream first, so the first entry is where the flow breaks. */
  faults: FlowFault[];
}

type Lane = Omit<MetaPoolStat, 'suggestedSize'>;

const STAGE_ORDER: Record<FlowStage, number> = { cli: 0, gate: 1, ide: 2, agent: 3 };

function laneFaults(stage: 'ide' | 'agent', lane: Lane | undefined, now: number): FlowFault[] {
  if (!lane) return [];
  const faults: FlowFault[] = [];
  if (lane.bootFailure) {
    const { sessionId, message, consecutive, retryInMs } = lane.bootFailure;
    faults.push({
      stage, tone: 'fail', title: `${sessionId} failed to start${consecutive > 1 ? ` ×${consecutive}` : ''}`,
      detail: `${message} · retry in ${Math.max(1, Math.round(retryInMs / 1000))}s`,
    });
  }
  if (lane.capacityLimit) {
    faults.push({
      stage, tone: 'warn', title: 'Held back by resources',
      detail: [lane.capacityLimit.reason, ...lane.capacityLimit.actions].join(' · '),
    });
  } else if (lane.waitingForCapacity) {
    faults.push({ stage, tone: 'warn', title: 'Waiting for a process slot', detail: `${lane.live}/${lane.size} running` });
  }
  if (lane.held) {
    faults.push({ stage, tone: 'warn', title: 'Paused', detail: 'Recovery is verifying sessions' });
  }
  if (lane.lastRetirement && isRecent(lane.lastRetirement.at, now)) {
    const { sessionId, reason } = lane.lastRetirement;
    faults.push({
      stage, tone: 'warn', title: sessionId === '*' ? 'All sessions replaced' : `${sessionId} replaced`, detail: reason,
    });
  }
  return faults;
}

function laneTone(lane: Lane | undefined, faults: readonly FlowFault[]): FlowTone {
  if (!lane) return 'off';
  if (faults.some((fault) => fault.tone === 'fail')) return 'fail';
  if (faults.length > 0) return 'warn';
  if (lane.busy > 0) return 'live';
  return lane.live > 0 ? 'idle' : 'warn';
}

/**
 * Reduces the live pool status to what the flow diagram draws: a tone per stage,
 * request traffic per wire and every fault, ordered so the first one is where
 * the request path is broken.
 */
export function flowModel(status: MetaPoolsStatus | null, fetchFailed: boolean, now: number): FlowModel {
  const pool = status?.pool;
  const reserved = status?.reserved;
  const admission = status?.processAdmission;
  const availability = status?.availability;
  const health = status?.health;
  const faults: FlowFault[] = [];

  if (fetchFailed) {
    faults.push({ stage: 'cli', tone: 'fail', title: 'Live status unavailable', detail: 'The backend did not answer', action: 'retry-status' });
  } else if (availability?.selectionRequired) {
    faults.push({ stage: 'cli', tone: 'fail', title: 'No CLI selected', detail: availability.message, action: 'choose-cli' });
  } else if (availability?.state === 'failed') {
    faults.push({ stage: 'cli', tone: 'fail', title: 'CLI failed to start', detail: availability.message });
  }
  if (health && health.state !== 'healthy') {
    faults.push({
      stage: 'cli', tone: health.state === 'needs-action' ? 'fail' : 'warn',
      title: health.state === 'recovering' ? 'Recovering' : health.state === 'degraded' ? 'Degraded' : 'Sign-in or access failed',
      detail: health.lastFailure?.summary ?? health.message, action: 'health',
    });
  }
  if (admission?.closed) {
    faults.push({ stage: 'gate', tone: 'fail', title: 'Process admission closed', detail: 'No new CLI processes can start' });
  } else if (admission && admission.queued > 0 && admission.processes >= admission.maxProcesses) {
    faults.push({
      stage: 'gate', tone: 'warn', title: 'Process limit reached',
      detail: `${admission.processes}/${admission.maxProcesses} processes · ${admission.queued} queued`,
    });
  }
  const ideFaults = laneFaults('ide', reserved, now);
  const agentFaults = laneFaults('agent', pool, now);
  faults.push(...ideFaults, ...agentFaults);

  const cliFaults = faults.filter((fault) => fault.stage === 'cli');
  const gateFaults = faults.filter((fault) => fault.stage === 'gate');
  const running = Boolean(pool || reserved);
  const busy = (pool?.busy ?? 0) + (reserved?.busy ?? 0);
  const queued = (admission?.queued ?? 0) + (pool?.waiting ?? 0) + (reserved?.waiting ?? 0);
  const upstreamTone = (stageFaults: readonly FlowFault[]): FlowTone => {
    if (stageFaults.some((fault) => fault.tone === 'fail')) return 'fail';
    if (stageFaults.length > 0) return 'warn';
    if (!running) return 'off';
    return busy > 0 ? 'live' : 'idle';
  };

  return {
    tones: {
      cli: upstreamTone(cliFaults),
      gate: upstreamTone(gateFaults),
      ide: laneTone(reserved, ideFaults),
      agent: laneTone(pool, agentFaults),
    },
    traffic: {
      inbound: busy + queued,
      ide: (reserved?.busy ?? 0) + (reserved?.waiting ?? 0),
      agent: (pool?.busy ?? 0) + (pool?.waiting ?? 0),
    },
    queued,
    // Stable sort: within a stage, failures are pushed before warnings.
    faults: faults.sort((a, b) => STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage]),
  };
}
