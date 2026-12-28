import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { flowModel, type FlowFault, type FlowStage, type FlowTone } from '../../lib/metasession-flow.js';
import { providerLabel } from '../../lib/meta-model.js';
import { sessionSeq } from '../../lib/metasession-format.js';
import { LANE_INFO, sessionWork } from '../../lib/metasession-view.js';
import type { MetaPoolStat, MetaPoolsStatus, MetaSessionInfo, MetaSessionState } from '../../lib/types.js';
import { Tooltip } from '../../components/tooltip.js';
import './metasession-flow.css';

/** Milliseconds an exiting session lingers so its removal animates. */
export const EXIT_MS = 320;

/** Most moving request dots drawn on one wire. */
const MAX_PULSES = 4;

const STATE_LABEL: Record<MetaSessionState, string> = { warming: 'Warming', idle: 'Idle', busy: 'Busy' };

const STATE_HINT: Record<MetaSessionState | 'retiring', string> = {
  warming: 'Starting up (arc spinning); not ready for work yet.',
  idle: 'Ready and waiting for the next request (outlined).',
  busy: 'Working on a request right now (filled).',
  retiring: 'Finishing its current turn, then closing.',
};

const TONE_LABEL: Record<FlowTone, string> = {
  off: 'off', idle: 'ready', live: 'serving', warn: 'degraded', fail: 'failing',
};

const STAGE_LABEL: Record<FlowStage, string> = { cli: 'CLI', gate: 'Gate', ide: 'IDE', agent: 'Agent' };

type Lane = Omit<MetaPoolStat, 'suggestedSize'>;
type GhostState = 'off' | 'pending' | 'held' | 'waiting' | 'warming';

const GHOST_LABEL: Record<GhostState, string> = {
  off: 'Not running',
  pending: 'Starts on save',
  held: 'Held back: not enough resources',
  waiting: 'Waiting for a process slot',
  warming: 'Starting',
};

/** A session target the user edits right on its lane. */
export interface FlowTarget {
  value: number;
  min: number;
  max: number;
  onChange: (next: number) => void;
}

/**
 * Merges the live sessions with recently removed ones so additions animate in
 * and removals animate out. Ids increase monotonically and never re-enter.
 */
export function useAnimatedSessions(
  sessions: readonly MetaSessionInfo[],
): Array<{ info: MetaSessionInfo; exiting: boolean }> {
  const [rendered, setRendered] = useState<Array<{ info: MetaSessionInfo; exiting: boolean }>>([]);
  const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const timersRef = timers.current;
    setRendered((prev) => {
      const liveIds = new Set(sessions.map((s) => s.id));
      const next = sessions.map((info) => ({ info, exiting: false }));
      for (const item of prev) {
        if (!liveIds.has(item.info.id)) {
          if (!timersRef.has(item.info.id)) {
            timersRef.set(item.info.id, setTimeout(() => {
              timersRef.delete(item.info.id);
              setRendered((cur) => cur.filter((x) => x.info.id !== item.info.id));
            }, EXIT_MS));
          }
          next.push({ info: item.info, exiting: true });
        }
      }
      return next.sort((a, b) => sessionSeq(a.info.id) - sessionSeq(b.info.id));
    });
  }, [sessions]);

  useEffect(() => {
    const timersRef = timers.current;
    return () => {
      for (const timer of timersRef.values()) clearTimeout(timer);
      timersRef.clear();
    };
  }, []);

  return rendered;
}

/** A wire between two stages: moving dots are live requests; a failing stage breaks it. */
function Wire({ traffic, tone }: { traffic: number; tone: FlowTone }) {
  const pulses = tone === 'off' ? 0 : Math.min(MAX_PULSES, traffic);
  const style = { '--mf-speed': `${Math.max(0.7, 2 - traffic * 0.25)}s` } as CSSProperties;
  return (
    <span className={`mf-wire mf-wire-${tone} mf-tone-${tone}`} style={style} aria-hidden="true" data-pulses={pulses}>
      {Array.from({ length: pulses }, (_, index) => (
        <i key={index} className="mf-pulse" style={{ '--i': index } as CSSProperties} />
      ))}
      {tone === 'fail' && <b className="mf-break">✕</b>}
    </span>
  );
}

function Node({ tone, label, hint, aria, children, className = '' }: {
  tone: FlowTone;
  label: string;
  /** Tooltip explaining the block and the number inside it. */
  hint: string;
  aria: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Tooltip label={hint}>
    <div className={`mf-node mf-tone-${tone} ${className}`} role="group" aria-label={aria}>
      <span className="mf-node-core">
        {children}
        {(tone === 'fail' || tone === 'warn') && <span className="mf-node-flag" aria-hidden="true">!</span>}
      </span>
      <span className="mf-node-label">{label}</span>
    </div>
    </Tooltip>
  );
}

function Gate({ admission, tone, queued }: {
  admission: MetaPoolsStatus['processAdmission'];
  tone: FlowTone;
  queued: number;
}) {
  const circumference = 2 * Math.PI * 18;
  const ratio = admission ? Math.min(1, admission.processes / Math.max(1, admission.maxProcesses)) : 0;
  const summary = admission
    ? `${admission.processes}/${admission.maxProcesses} processes · ${admission.warmProcesses}/${admission.maxWarmProcesses} warm · ${admission.queued}/${admission.maxQueued} queued`
    : 'Process budget not reported';
  const hint = admission
    ? `Process gate (${TONE_LABEL[tone]}): every background CLI process must pass here, so the app never runs more than the machine can handle.
${admission.processes} = CLI processes running now, out of ${admission.maxProcesses} allowed. The ring fills toward that limit.
Warm sessions: ${admission.warmProcesses} of ${admission.maxWarmProcesses}.
Waiting for a slot: ${admission.queued} of ${admission.maxQueued} (one dot under the ring per waiting request).`
    : 'Process gate: the process budget has not been reported yet.';
  return (
    <Node tone={tone} label="Gate" hint={hint} aria={`Process gate: ${TONE_LABEL[tone]}. ${summary}`} className="mf-gate">
      <svg className="mf-ring" viewBox="0 0 44 44" aria-hidden="true">
        <circle className="mf-ring-track" cx="22" cy="22" r="18" />
        <circle className="mf-ring-fill" cx="22" cy="22" r="18"
          strokeDasharray={`${(ratio * circumference).toFixed(1)} ${circumference.toFixed(1)}`} />
      </svg>
      <span className="mf-node-num">{admission ? admission.processes : '—'}</span>
      {queued > 0 && (
        <span className="mf-queue" aria-hidden="true">
          {Array.from({ length: Math.min(5, queued) }, (_, index) => <i key={index} style={{ '--i': index } as CSSProperties} />)}
        </span>
      )}
    </Node>
  );
}

function Stepper({ lane, target, disabled }: { lane: 'ide' | 'agent'; target: FlowTarget; disabled: boolean }) {
  const noun = lane === 'ide' ? 'IDE sessions' : 'agent sessions';
  const set = (next: number) => target.onChange(Math.min(target.max, Math.max(target.min, next)));
  return (
    <span className="mf-stepper">
      <button type="button" aria-label={`Fewer ${noun}`} disabled={disabled || target.value <= target.min}
        onClick={() => set(target.value - 1)}>−</button>
      <output key={target.value} aria-label={`${lane === 'ide' ? 'IDE' : 'Agent'} sessions target`}>{target.value}</output>
      <button type="button" aria-label={`More ${noun}`} disabled={disabled || target.value >= target.max}
        onClick={() => set(target.value + 1)}>+</button>
    </span>
  );
}

function FlowLane({ lane, stats, tone, traffic, target, disabled, suggested, onOpen, extra }: {
  lane: 'ide' | 'agent';
  stats: Lane | undefined;
  tone: FlowTone;
  traffic: number;
  target: FlowTarget;
  disabled: boolean;
  suggested?: number;
  onOpen: (id: string) => void;
  extra?: ReactNode;
}) {
  const rendered = useAnimatedSessions(stats?.sessions ?? NO_SESSIONS);
  const pending = stats ? target.value - stats.size : 0;
  const liveCount = rendered.filter((item) => !item.exiting).length;
  const ghosts = Math.max(0, target.value - liveCount);
  const ghostState: GhostState = !stats ? 'off'
    : pending > 0 ? 'pending'
    : stats.capacityLimit ? 'held'
    : stats.waitingForCapacity ? 'waiting' : 'warming';
  const warming = stats?.sessions.filter((session) => session.state === 'warming').length ?? 0;
  const converging = stats && pending === 0 ? (warming > 0 ? 'grow' : stats.live > stats.size ? 'shrink' : null) : null;
  const info = LANE_INFO[lane];
  const counts = stats
    ? `${stats.busy} busy, ${stats.idle} idle, ${stats.live} of ${stats.size} running${stats.waiting ? `, ${stats.waiting} queued` : ''}`
    : 'not running';
  const laneHint = `${info.title} (${TONE_LABEL[tone]}): ${info.description}
Now: ${counts}.
The number between − and + is how many sessions this pool should keep; changes apply when you save.
Each circle on the right is one session; the number inside is how many requests it has served.`;
  return (
    <div className={`mf-lane mf-lane-${lane} mf-tone-${tone}`} role="group" aria-label={`${info.title}: ${counts}`}>
      <Wire traffic={traffic} tone={tone} />
      <span className="mf-lane-head">
        <Tooltip label={laneHint}><span className="mf-lane-tag" tabIndex={0}>{info.tag}</span></Tooltip>
        <Stepper lane={lane} target={target} disabled={disabled} />
        {pending !== 0 && <Tooltip label={pending > 0
          ? `${pending} more session${pending === 1 ? '' : 's'} will start when you save.`
          : `${-pending} session${pending === -1 ? '' : 's'} will retire when you save.`}>
          <span className={`mf-delta mf-delta-${pending > 0 ? 'grow' : 'shrink'}`} tabIndex={0}>
            {pending > 0 ? `+${pending}` : pending}
          </span>
        </Tooltip>}
        {converging && <span className={`mf-converge mf-converge-${converging}`} role="status"
          aria-label={converging === 'grow' ? `Starting sessions up to ${stats!.size}` : `Retiring sessions down to ${stats!.size}`} />}
        {suggested !== undefined && suggested !== target.value && (
          <Tooltip label={`Suggested pool size: ${suggested}, based on the most sessions agents used at once recently. Click to use it.`}>
            <button type="button" className="mf-suggest" disabled={disabled}
              aria-label={`Use suggested size ${suggested}`} onClick={() => target.onChange(suggested)}>✦ {suggested}</button>
          </Tooltip>
        )}
        {(stats?.waiting ?? 0) > 0 && <Tooltip label={`Requests waiting for a free session in this pool: ${stats!.waiting}.`}>
          <span className="mf-waiting" tabIndex={0}>{stats!.waiting}</span>
        </Tooltip>}
      </span>
      <span className="mf-slots" role="list" aria-label={`${info.title} sessions`}>
        {rendered.map(({ info: session, exiting }) => {
          const surplus = lane === 'agent' && pending < 0 && !exiting && sessionSeq(session.id) > target.value;
          const work = sessionWork(session, lane);
          const hint = `Session ${session.id} · ${session.retiring ? 'Retiring' : STATE_LABEL[session.state]}
${STATE_HINT[session.retiring ? 'retiring' : session.state]}
${session.served} = requests (turns) it has served so far.
Now: ${work}.${surplus ? '\nAbove the new target: retires when you save.' : ''}
Click for details.`;
          return (
            <Tooltip key={session.id} label={hint}>
              <button type="button" role="listitem"
                className={`mf-slot mf-slot-${session.retiring ? 'retiring' : session.state}${exiting ? ' is-exit' : ''}${surplus ? ' is-surplus' : ''}`}
                aria-label={`Metasession ${session.id}: ${STATE_LABEL[session.state]}, ${session.served} turns, ${work}${surplus ? ', retires on save' : ''}. View details`}
                aria-haspopup="dialog"
                disabled={exiting} onClick={() => onOpen(session.id)}>
                <span className="mf-slot-n">{session.served}</span>
              </button>
            </Tooltip>
          );
        })}
        {Array.from({ length: ghosts }, (_, index) => (
          <Tooltip key={`ghost-${index}`} label={`Empty slot ${liveCount + index + 1} (dashed): ${GHOST_LABEL[ghostState]}. The pool target asks for this session but it isn't running yet.`}>
            <span role="listitem" tabIndex={0} className={`mf-slot mf-slot-ghost mf-ghost-${ghostState}`}
              aria-label={`Slot ${liveCount + index + 1}: ${GHOST_LABEL[ghostState]}`} />
          </Tooltip>
        ))}
        {extra}
      </span>
    </div>
  );
}

const NO_SESSIONS: MetaSessionInfo[] = [];

function OtherLane({ otherCli }: { otherCli: NonNullable<MetaPoolsStatus['otherCli']> }) {
  const info = LANE_INFO.other;
  const traffic = otherCli.interactive + otherCli.headless;
  const shown = (count: number) => Math.min(6, count);
  return (
    <div className={`mf-lane mf-lane-other mf-tone-${traffic > 0 ? 'live' : 'idle'}`} role="group"
      aria-label={`${info.title}: ${otherCli.interactive} interactive, ${otherCli.headless} one-shot`}>
      <Wire traffic={traffic} tone={traffic > 0 ? 'live' : 'idle'} />
      <span className="mf-lane-head">
        <Tooltip label={`${info.title}: ${info.description}
Interactive terminals now: ${otherCli.interactive}. One-shot runs now: ${otherCli.headless}. Each dot on the right is one process.`}>
          <span className="mf-lane-tag" tabIndex={0}>{info.tag}</span>
        </Tooltip>
      </span>
      <span className="mf-slots" aria-hidden="true">
        {traffic === 0 && <span className="mf-none">No terminals or one-shot runs</span>}
        {Array.from({ length: shown(otherCli.interactive) }, (_, index) => <i key={`t${index}`} className="mf-proc mf-proc-term" title="Interactive terminal" />)}
        {Array.from({ length: shown(otherCli.headless) }, (_, index) => <i key={`h${index}`} className="mf-proc mf-proc-run" title="One-shot CLI run" />)}
        {traffic > shown(otherCli.interactive) + shown(otherCli.headless) && (
          <span className="mf-more">+{traffic - shown(otherCli.interactive) - shown(otherCli.headless)}</span>
        )}
      </span>
    </div>
  );
}

/**
 * The whole metasession path as one live diagram: IDE requests → the selected
 * CLI → the process gate → the IDE and agent pools (plus other CLI processes).
 * Dots on the wires are live requests, slots are sessions, and any failing
 * stage turns red, breaks its wire and is listed with what to do.
 */
export function MetasessionFlow({
  status, failed, now, enabled, disabled, onToggle, agent, ide, suggested, onOpenSession, faultAction, onDemand,
}: {
  status: MetaPoolsStatus | null;
  /** The live status request failed. */
  failed: boolean;
  now: number;
  enabled: boolean;
  disabled: boolean;
  onToggle: (next: boolean) => void;
  agent: FlowTarget;
  ide: FlowTarget;
  suggested?: number;
  onOpenSession: (id: string) => void;
  faultAction?: (fault: FlowFault) => ReactNode;
  /** On-demand sessions shown in the agent lane while no warm pool runs. */
  onDemand?: ReactNode;
}) {
  const model = flowModel(status, failed, now);
  const availability = status?.availability;
  const provider = availability ? providerLabel(availability.providerId) : 'CLI';
  const sourceTone: FlowTone = model.traffic.inbound > 0 ? 'live' : status?.pool || status?.reserved ? 'idle' : 'off';
  return (
    <section className={`mf${enabled ? '' : ' is-cold'}`} aria-label="Metasession live flow">
      <div className="mf-pipe">
        <Node tone={sourceTone} label="Requests" className="mf-source"
          hint={`Requests: AI work sent by the IDE and agents.
${model.traffic.inbound} = requests in flight right now. The moving dots on the lines are these requests travelling to a session.`}
          aria={`Requests: ${model.traffic.inbound} in flight`}>
          <span className="mf-node-num">{model.traffic.inbound}</span>
        </Node>
        <Wire traffic={model.traffic.inbound} tone={model.tones.cli} />
        <Node tone={model.tones.cli} label={provider} className="mf-cli"
          hint={`${provider} (${TONE_LABEL[model.tones.cli]}): the AI CLI that runs every metasession.${availability?.message ? `\n${availability.message}` : ''}
Power button: on keeps warm sessions ready; off starts a session only when a request arrives.`}
          aria={`${provider}: ${TONE_LABEL[model.tones.cli]}`}>
          <button type="button" role="switch" aria-checked={enabled} aria-label="Keep metasessions warm"
            className="mf-power" disabled={disabled} onClick={() => onToggle(!enabled)}>
            <span aria-hidden="true">⏻</span>
          </button>
        </Node>
        <Wire traffic={model.traffic.inbound} tone={model.tones.gate} />
        <Gate admission={status?.processAdmission} tone={model.tones.gate} queued={model.queued} />
        <div className="mf-lanes">
          <FlowLane lane="ide" stats={status?.reserved} tone={model.tones.ide} traffic={model.traffic.ide}
            target={ide} disabled={disabled} onOpen={onOpenSession} />
          <FlowLane lane="agent" stats={status?.pool} tone={model.tones.agent} traffic={model.traffic.agent}
            target={agent} disabled={disabled} suggested={suggested} onOpen={onOpenSession} extra={onDemand} />
          {status?.otherCli && <OtherLane otherCli={status.otherCli} />}
        </div>
      </div>
      {model.faults.length > 0 && (
        <ul className="mf-faults" aria-label="Where metasessions are failing">
          {model.faults.map((fault) => (
            <li key={`${fault.stage}-${fault.title}`} className={`mf-fault mf-fault-${fault.tone}`}
              role={fault.tone === 'fail' ? 'alert' : 'status'}>
              <span className="mf-fault-stage">{STAGE_LABEL[fault.stage]}</span>
              <strong>{fault.title}</strong>
              <span className="mf-fault-detail">{fault.detail}</span>
              {faultAction?.(fault)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
