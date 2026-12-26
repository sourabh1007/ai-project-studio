/**
 * Persistent, per-feature store for the Review Board's AI analysis run.
 *
 * The analysis is **parallel and self-healing**: perspectives are reviewed
 * concurrently up to the warm metasession capacity (so 5 warm sessions judge 5
 * perspectives at once instead of one-by-one), each request is retried with
 * backoff before it is surfaced as an error, and the whole run keeps going even
 * when the Review Board page unmounts (the reviewer switched tabs/windows). The
 * page is a thin subscriber over this store via `useSyncExternalStore`, so
 * navigating away and back shows the live progress instead of restarting.
 *
 * All pure decision logic lives in `../../lib/review-board-progress.ts` (which
 * the UI coverage gate exercises); this module is the thin, stateful IO shell
 * that drives it — the same ports-and-adapters split the backend uses.
 */

import type {
  MetaPoolsStatus,
  PerspectiveAnalysis,
  PerspectiveCheck,
  PrReview,
  RationalePoint,
  ReviewBoard,
  ReviewBoardPerspectiveEvent,
  ReviewBoardRatingChange,
  ReviewCapacityState,
  ReviewFailureClass,
  ReviewOptions,
  ReviewRun,
  ReviewTransport,
} from '../../lib/types.js';
import { ApiError, type StreamHooks } from '../../lib/api.js';
import { notify } from '../../lib/toasts.js';
import { reviewSettledNotification } from '../notifications/notification-events.js';
import { metaConcurrency } from '../../lib/meta-concurrency.js';
import {
  applyAgentRatingChange,
  mapWithDynamicConcurrency,
  mergeAnalyzedPerspective,
  runWithRetry,
  RetryCancelledError,
} from '../../lib/review-board-progress.js';
import {
  beginSignoffIdentityRefresh,
  canCertifySignoff,
  clearPerspectivesReviewed,
  emptySignoff,
  parseSignoff,
  recordSignoffIdentityFailure,
  resolveSignoffIdentity,
  syncSignoffIdentity,
  withPerspectiveReviewed,
  withPrReviewCleared,
  withPrReviewed,
  type SignoffState,
} from '../../lib/review-signoff.js';
import {
  parseResolutions,
  withResolution,
  type FindingResolution,
  type FindingResolutionMap,
} from '../../lib/review-format.js';

/**
 * Default parallelism when the warm-pool status can't be read — a single turn
 * at a time, matching the safe cold-path behaviour.
 */
const FALLBACK_CONCURRENCY = 1;
/** Attempts (initial + retries) before a perspective is marked failed. */
const MAX_ATTEMPTS = 3;
/** Backoff before the retry that follows a failed attempt (grows per attempt). */
const RETRY_BACKOFF_MS = 1_500;
/** Poll interval while waiting for the change graph to rebuild after a pull. */
const PREP_POLL_MS = 1_500;
/** Give up waiting for the change-graph rebuild after this long. */
const PREP_TIMEOUT_MS = 600_000;
const BULK_REVIEW_CONCURRENCY = 3;
/** A review stream with no event (the backend heartbeats every ~15 s) for this long is treated as lost. */
const STREAM_IDLE_MS = 45_000;
/** First reconnect delay; doubles per consecutive loss up to RECONNECT_MAX_MS. */
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

/** The subset of the API client the store drives. */
interface ReviewBoardRunApi {
  getReviewBoard(featureId: string): Promise<ReviewBoard>;
  configureReviewBoard?(featureId: string, options: ReviewOptions): Promise<ReviewBoard>;
  analyzeReviewBoardPerspective(
    featureId: string,
    perspectiveId: string,
    signal?: AbortSignal,
  ): Promise<PerspectiveAnalysis>;
  /**
   * Server-side whole-board fan-out. The backend runs every perspective across
   * the warm pool (reserving one session) and streams one event per lens as it
   * settles, so the parallelism is bounded by the pool rather than the browser's
   * per-origin socket cap. `onEvent` is called for each streamed event; the
   * promise resolves when the stream ends.
   */
  analyzeReviewBoardPerspectives(
    featureId: string,
    onEvent: (event: ReviewBoardPerspectiveEvent) => void,
    signal?: AbortSignal,
    hooks?: StreamHooks,
  ): Promise<void>;
  /**
   * Reattach to the server-owned run without starting work. Optional so lean
   * callers/tests can omit it; without it a lost stream fails the pass as before.
   */
  streamReviewBoardRun?(
    featureId: string,
    onEvent: (event: ReviewBoardPerspectiveEvent) => void,
    signal?: AbortSignal,
    hooks?: StreamHooks,
  ): Promise<void>;
  /** Read the current PR review (used to poll the change-graph rebuild). */
  getPrReview(featureId: string): Promise<PrReview>;
  retryPrReviewStep?(featureId: string, step: 'changeGraph'): Promise<PrReview>;
  settleReviewBoardQueue?(featureId: string): Promise<unknown>;
  /** Re-provision the worktree to the latest remote head and rebuild. */
  pullLatestPrReview(featureId: string): Promise<PrReview>;
  /**
   * Live warm-metasession pool status, used to size how many perspectives run
   * in parallel so warm capacity is exploited. Optional so leaner callers/tests
   * can omit it; absent or failing falls back to one-at-a-time.
   */
  getMetaPools?(): Promise<MetaPoolsStatus>;
}

export type PerspectiveStatus =
  | 'idle'
  | 'pending'
  | 'analyzing'
  | 'retrying'
  | 'done'
  | 'skipped'
  | 'error';

export interface PerspectiveProgress {
  status: PerspectiveStatus;
  skipReason: string | null;
  /** What the reviewer checked to justify the rating, or null. */
  checked: string | null;
  /** Evidence-backed labeled narrative justifying the rating. */
  rationale: RationalePoint[];
  /** Line-by-line audit trail of what was inspected and each outcome. */
  checks: PerspectiveCheck[];
  error: string | null;
  /** Why the perspective failed (or is retrying), when the backend classified it. */
  failureClass?: ReviewFailureClass | null;
  /** Ran (or is running) on a warm metasession or a one-off cold CLI process. */
  transport?: ReviewTransport | null;
  /** 1-based attempt currently running (>1 means a self-healing retry). */
  attempt: number;
  /** Actual analysis time, including retries; excludes time waiting in the queue. */
  timing?: ReviewTiming | null;
  /**
   * Set when the review agent revised this rating during a discussion. Records
   * why the agent was convinced so the change is auditable in the detail panel.
   */
  agentAdjustment?: { justification: string } | null;
}

export interface ReviewTiming {
  startedAt: number;
  finishedAt: number | null;
}

export interface ReviewBoardRunState {
  board: ReviewBoard | null;
  loading: boolean;
  loadError: string | null;
  analyzed: boolean;
  running: boolean;
  queued: boolean;
  /** Latest full review: evidence preparation + analysis, excluding its queue wait. */
  timing: ReviewTiming | null;
  preparationTiming: ReviewTiming | null;
  progress: Record<string, PerspectiveProgress>;
  /**
   * "Take latest" preparation phase shown before an analysis pass: re-provision
   * the PR worktree to the latest remote head, then wait for the change graph to
   * rebuild. `active` drives the progress banner; `error` surfaces a failure.
   */
  prep: PrepPhase;
  /** Human sign-off layered over the AI verdict; persisted per feature. */
  signoff: SignoffState;
  /** Human resolve/ignore decisions per finding; persisted per feature. */
  resolutions: FindingResolutionMap;
  publications: Record<string, 'pending' | 'posted' | 'uncertain'>;
  resolutionReasons: Record<string, string>;
  /** Set while the review stream is lost and the store is reattaching; the run keeps going on the backend. */
  reconnecting: { attempt: number; since: number } | null;
  /** What the run is waiting for before it can dispatch perspectives (warm capacity), if anything. */
  capacity: ReviewCapacityState | null;
}

/** Progress of the optional "take latest from remote" step before analysis. */
export interface PrepPhase {
  active: boolean;
  message: string;
  error: string | null;
}

const IDLE_PREP: PrepPhase = { active: false, message: '', error: null };

const EMPTY_STATE: ReviewBoardRunState = {
  board: null,
  loading: false,
  loadError: null,
  analyzed: false,
  running: false,
  queued: false,
  timing: null,
  preparationTiming: null,
  progress: {},
  prep: IDLE_PREP,
  signoff: emptySignoff(),
  resolutions: {},
  publications: {},
  resolutionReasons: {},
  reconnecting: null,
  capacity: null,
};

/** Internal per-feature record: public state plus the live run's control. */
interface FeatureRecord {
  state: ReviewBoardRunState;
  runToken: number;
  controller: AbortController | null;
  loadToken: number;
  loadPromise: Promise<void> | null;
  livePromise: Promise<void> | null;
  loadMode: 'refresh' | 'force' | null;
  timingToken: number;
  /** A persisted `running` run revision the backend said it is not executing; not re-followed. */
  idleRun?: string;
}

function messageOf(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

/** A lost connection to the review stream rather than a failure of the review itself. */
function isConnectionLoss(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof ApiError && (error.status === 0 || error.status >= 502));
}

/** A thrown value that represents an aborted/cancelled request. */
function isAbort(error: unknown): boolean {
  return (
    error instanceof RetryCancelledError ||
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

class ReviewBoardRunStore {
  private readonly records = new Map<string, FeatureRecord>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private bulkQueue: { featureId: string; api: ReviewBoardRunApi; retry: boolean }[] = [];
  private readonly bulkActive = new Set<string>();
  private readonly autoScheduled = new Set<string>();
  private readonly removed = new Set<string>();

  /** Stop queued and active work for a feature removed from the workspace. */
  remove(featureId: string): void {
    this.removed.add(featureId);
    this.bulkQueue = this.bulkQueue.filter((job) => job.featureId !== featureId);
    const rec = this.records.get(featureId);
    if (rec) {
      rec.runToken += 1;
      rec.loadToken += 1;
      rec.timingToken += 1;
      rec.controller?.abort();
      rec.state = { ...EMPTY_STATE };
      this.emit(featureId);
    }
  }

  /** App-owned queue: importing or viewing a batch never depends on a mounted tracker. */
  enqueueBulk(featureIds: string[], api: ReviewBoardRunApi, opts: { retry?: boolean } = {}): void {
    for (const featureId of featureIds) {
      const state = this.getState(featureId);
      if (this.removed.has(featureId) || this.bulkActive.has(featureId) || this.bulkQueue.some((job) => job.featureId === featureId) ||
          state.running || state.prep.active ||
          (!opts.retry && (this.autoScheduled.has(featureId) || state.analyzed || state.loadError || state.prep.error))) continue;
      this.autoScheduled.add(featureId);
      this.bulkQueue.push({ featureId, api, retry: opts.retry === true });
      this.update(featureId, (prev) => ({ ...prev, queued: true }));
    }
    this.pumpBulk();
  }

  private pumpBulk(): void {
    while (this.bulkActive.size < BULK_REVIEW_CONCURRENCY && this.bulkQueue.length) {
      const job = this.bulkQueue.shift()!;
      const state = this.getState(job.featureId);
      if (state.running || state.prep.active || (!job.retry && state.analyzed)) {
        this.update(job.featureId, (prev) => ({ ...prev, queued: false }));
        continue;
      }
      this.bulkActive.add(job.featureId);
      void this.analyze(job.featureId, job.api, { waitForGraph: true })
        .catch((error) => this.update(job.featureId, (prev) => ({
          ...prev, queued: false,
          prep: { active: false, message: '', error: messageOf(error, 'Failed to start the review.') },
        })))
        .finally(() => {
          this.bulkActive.delete(job.featureId);
          this.pumpBulk();
        });
    }
  }

  private record(featureId: string): FeatureRecord {
    let rec = this.records.get(featureId);
    if (!rec) {
      rec = {
        state: {
          ...EMPTY_STATE,
          signoff: this.loadSignoff(featureId),
          resolutions: this.loadResolutions(featureId),
          ...this.loadFindingMetadata(featureId),
        },
        runToken: 0,
        controller: null,
        loadToken: 0,
        loadPromise: null,
        livePromise: null,
        loadMode: null,
        timingToken: 0,
      };
      this.records.set(featureId, rec);
    }
    return rec;
  }

  /** localStorage key holding a feature's persisted human sign-off. */
  private signoffKey(featureId: string): string {
    return `rb-signoff:${featureId}`;
  }

  /** Read persisted sign-off, tolerating an absent or corrupt store. */
  private loadSignoff(featureId: string): SignoffState {
    try {
      const raw = globalThis.localStorage?.getItem(this.signoffKey(featureId));
      return raw ? parseSignoff(JSON.parse(raw)) : emptySignoff();
    } catch {
      return emptySignoff();
    }
  }

  /** Persist sign-off, ignoring any storage failure (private mode, quota). */
  private saveSignoff(featureId: string, signoff: SignoffState): void {
    try {
      globalThis.localStorage?.setItem(
        this.signoffKey(featureId),
        JSON.stringify(signoff),
      );
    } catch {
      /* best-effort persistence only */
    }
  }

  /** Apply a pure transform to the sign-off, then persist and emit. */
  private updateSignoff(
    featureId: string,
    change: (prev: SignoffState) => SignoffState,
  ): void {
    this.update(featureId, (prev) => {
      const signoff = change(prev.signoff);
      if (signoff === prev.signoff) return prev;
      this.saveSignoff(featureId, signoff);
      return { ...prev, signoff };
    });
  }

  /** Mark a single perspective reviewed (or clear it) by the human reviewer. */
  setPerspectiveReviewed(
    featureId: string,
    perspectiveId: string,
    reviewed: boolean,
  ): void {
    if (reviewed && !canCertifySignoff(this.record(featureId).state.signoff)) {
      return;
    }
    this.updateSignoff(featureId, (prev) =>
      withPerspectiveReviewed(
        prev,
        perspectiveId,
        reviewed ? new Date().toISOString() : null,
      ),
    );
  }

  /** Mark the whole PR reviewed; the pure guard ignores it unless all are. */
  markPrReviewed(featureId: string, perspectiveIds: readonly string[]): void {
    if (!canCertifySignoff(this.record(featureId).state.signoff)) {
      return;
    }
    this.updateSignoff(featureId, (prev) =>
      withPrReviewed(prev, perspectiveIds, new Date().toISOString()),
    );
  }

  /** Re-open a PR that was marked reviewed, keeping per-perspective sign-offs. */
  clearPrReviewed(featureId: string): void {
    this.updateSignoff(featureId, (prev) => withPrReviewCleared(prev));
  }

  /** localStorage key holding a feature's finding resolve/ignore decisions. */
  private resolutionsKey(featureId: string): string {
    return `rb-resolutions:${featureId}`;
  }

  /** Read persisted resolutions, tolerating an absent or corrupt store. */
  private loadResolutions(featureId: string): FindingResolutionMap {
    try {
      const raw = globalThis.localStorage?.getItem(
        this.resolutionsKey(featureId),
      );
      return raw ? parseResolutions(JSON.parse(raw)) : {};
    } catch {
      return {};
    }
  }

  /** Set (or clear, when null) the reviewer's decision for a single finding. */
  setFindingResolution(
    featureId: string,
    findingId: string,
    resolution: FindingResolution | null,
    reason?: string,
  ): void {
    this.update(featureId, (prev) => {
      const resolutions = withResolution(prev.resolutions, findingId, resolution);
      try {
        globalThis.localStorage?.setItem(
          this.resolutionsKey(featureId),
          JSON.stringify(resolutions),
        );
      } catch {
        /* best-effort persistence only */
      }
      const resolutionReasons = { ...prev.resolutionReasons };
      if (reason) resolutionReasons[findingId] = reason;
      else if (!resolution) delete resolutionReasons[findingId];
      this.saveFindingMetadata(featureId, prev.publications, resolutionReasons);
      return { ...prev, resolutions, resolutionReasons };
    });
  }

  private loadFindingMetadata(featureId: string): Pick<ReviewBoardRunState, 'publications' | 'resolutionReasons'> {
    try {
      const data = JSON.parse(globalThis.localStorage?.getItem(`rb-finding-metadata:${featureId}`) ?? '{}');
      return { publications: data.publications ?? {}, resolutionReasons: data.resolutionReasons ?? {} };
    } catch {
      return { publications: {}, resolutionReasons: {} };
    }
  }

  private saveFindingMetadata(featureId: string, publications: ReviewBoardRunState['publications'], resolutionReasons: Record<string, string>): void {
    try {
      globalThis.localStorage?.setItem(`rb-finding-metadata:${featureId}`, JSON.stringify({ publications, resolutionReasons }));
    } catch { /* best-effort persistence only */ }
  }

  setFindingPublication(featureId: string, findingId: string, publication: 'pending' | 'posted' | 'uncertain'): void {
    this.update(featureId, (prev) => {
      const publications = { ...prev.publications, [findingId]: publication };
      this.saveFindingMetadata(featureId, publications, prev.resolutionReasons);
      return { ...prev, publications };
    });
  }

  /** Current immutable snapshot for a feature (stable identity between edits). */
  getState(featureId: string): ReviewBoardRunState {
    return this.record(featureId).state;
  }

  subscribe(featureId: string, listener: () => void): () => void {
    let set = this.listeners.get(featureId);
    if (!set) {
      set = new Set();
      this.listeners.set(featureId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
    };
  }

  private emit(featureId: string): void {
    const set = this.listeners.get(featureId);
    if (set) for (const l of set) l();
  }

  private update(
    featureId: string,
    change: (prev: ReviewBoardRunState) => ReviewBoardRunState,
  ): void {
    if (this.removed.has(featureId)) return;
    const rec = this.record(featureId);
    rec.state = change(rec.state);
    this.emit(featureId);
  }

  private setProgress(
    featureId: string,
    perspectiveId: string,
    progress: PerspectiveProgress,
  ): void {
    this.update(featureId, (prev) => {
      let timing = prev.progress[perspectiveId]?.timing ?? null;
      if (progress.status === 'pending' || progress.status === 'idle') timing = null;
      else if (progress.status === 'analyzing' || progress.status === 'retrying') {
        if (!timing || timing.finishedAt !== null) timing = { startedAt: Date.now(), finishedAt: null };
      } else if (timing && timing.finishedAt === null) {
        timing = { ...timing, finishedAt: Date.now() };
      }
      return {
        ...prev,
        progress: { ...prev.progress, [perspectiveId]: { ...progress, timing } },
      };
    });
  }

  /**
   * Load the clean board. Never disturbs an in-flight run (so returning to the
   * tab keeps its progress); pass `force` to hard-reload from scratch.
   */
  async load(
    featureId: string,
    api: ReviewBoardRunApi,
    force = false,
  ): Promise<void> {
    if (this.removed.has(featureId)) return;
    const rec = this.record(featureId);
    if (!force && (rec.state.running || rec.state.prep.active || rec.state.queued)) {
      return rec.loadPromise ?? Promise.resolve();
    }
    if (rec.loadPromise && (!force || rec.loadMode === 'force')) {
      return rec.loadPromise;
    }
    const token = rec.loadToken + 1;
    rec.loadToken = token;
    rec.loadMode = force ? 'force' : 'refresh';
    this.update(featureId, (prev) => ({
      ...prev,
      loading: true,
      loadError: null,
      signoff: beginSignoffIdentityRefresh(prev.signoff),
    }));
    rec.loadPromise = (async () => {
      try {
        const board = await api.getReviewBoard(featureId);
        if (this.record(featureId).loadToken !== token) {
          return;
        }
        this.update(featureId, (prev) => {
          const keepResults = !force && prev.board !== null &&
            prev.board.run?.id === board.run?.id &&
            prev.board.run?.revision === board.run?.revision &&
            prev.board.pull.headSha === board.pull.headSha &&
            prev.board.reviewUpdatedAt === board.reviewUpdatedAt &&
            prev.board.perspectives.length === board.perspectives.length &&
            prev.board.perspectives.every((p) => board.perspectives.some((next) => next.id === p.id));
          let refreshed = board;
          const restored: Record<string, PerspectiveProgress> = {};
          const sameCapturedRun = prev.board?.run && board.run
            && prev.board.run.id === board.run.id
            && prev.board.pull.headSha === board.pull.headSha
            && prev.board.run.graphGeneratedAt === board.run.graphGeneratedAt;
          if (!force) {
            for (const perspective of board.perspectives) {
              const failure = board.run?.failures[perspective.id];
              if (failure !== undefined) {
                restored[perspective.id] = {
                  status: 'error', skipReason: null, checked: null,
                  rationale: [], checks: [], error: failure, attempt: 0,
                  failureClass: board.run?.failureClasses?.[perspective.id] ?? null,
                };
                continue;
              }
              const analysis = board.analyses?.[perspective.id];
              if (!analysis || (board.run && analysis.runId !== board.run.id) || analysis.perspectiveId !== perspective.id ||
                  analysis.perspective.id !== perspective.id) {
                if (sameCapturedRun && prev.progress[perspective.id]?.status === 'error') {
                  restored[perspective.id] = prev.progress[perspective.id];
                }
                continue;
              }
              restored[perspective.id] = {
                status: analysis.skipped ? 'skipped' : 'done',
                skipReason: analysis.skipReason, checked: analysis.summary,
                rationale: analysis.rationale, checks: analysis.checks, error: null, attempt: 0,
                transport: analysis.transport ?? null,
              };
            }
          }
          if (keepResults) {
            for (const perspective of prev.board!.perspectives) {
              const status = prev.progress[perspective.id]?.status;
              if (status === 'done' || status === 'skipped') {
                refreshed = mergeAnalyzedPerspective(refreshed, perspective);
              }
            }
          }
          const signoff = syncSignoffIdentity(
            prev.signoff,
            resolveSignoffIdentity(board),
            new Date().toISOString(),
          );
          this.saveSignoff(featureId, signoff);
          const newRun = prev.signoff.identity !== null && board.run &&
            prev.signoff.identity.runId !== board.run.id;
          if (newRun) {
            try { globalThis.localStorage?.removeItem(this.resolutionsKey(featureId)); } catch { /* best effort */ }
            this.saveFindingMetadata(featureId, {}, {});
          }
          return {
            ...prev,
            board: refreshed,
            progress: keepResults ? (board.run ? { ...prev.progress, ...restored } : { ...restored, ...prev.progress }) : restored,
            analyzed: (keepResults && prev.analyzed) || Object.keys(restored).length > 0,
            timing: keepResults || prev.timing?.finishedAt === null ? prev.timing : null,
            preparationTiming: keepResults || prev.timing?.finishedAt === null ? prev.preparationTiming : null,
            loading: false,
            loadError: null,
            signoff,
            ...(newRun ? { resolutions: {}, publications: {}, resolutionReasons: {} } : {}),
          };
        });
        // The run is executing server-side (another window started it, or the
        // backend resumed it after a restart): follow it live.
        if (board.run?.status === 'running') this.watch(featureId, api);
      } catch (error) {
        if (this.record(featureId).loadToken !== token) {
          return;
        }
        this.update(featureId, (prev) => {
          const signoff = recordSignoffIdentityFailure(
            prev.signoff,
            messageOf(error, 'Failed to refresh the review board.'),
          );
          this.saveSignoff(featureId, signoff);
          return {
            ...prev,
            loading: false,
            loadError: messageOf(error, 'Failed to load the review board.'),
            signoff,
          };
        });
      } finally {
        const current = this.record(featureId);
        if (current.loadToken === token) {
          current.loadPromise = null;
          current.loadMode = null;
        }
      }
    })();
    return rec.loadPromise;
  }

  /** Refresh saved explanations without resetting the locally owned stream. */
  async refreshLive(featureId: string, api: ReviewBoardRunApi): Promise<void> {
    if (this.removed.has(featureId)) return;
    const rec = this.record(featureId);
    if (!rec.state.running) return this.load(featureId, api);
    if (rec.livePromise) return rec.livePromise;
    // A running review always has a board; removal resets running state.
    const captured = rec.state.board!;
    const runToken = rec.runToken;
    const loadToken = rec.loadToken;
    rec.livePromise = (async () => {
      try {
        const snapshot = await api.getReviewBoard(featureId);
        if (this.removed.has(featureId) || rec.runToken !== runToken || rec.loadToken !== loadToken) return;
        this.update(featureId, (prev) => {
          const current = prev.board;
          if (!current || !prev.running ||
              current.run?.id !== captured.run?.id || snapshot.run?.id !== captured.run?.id ||
              snapshot.featureId !== featureId ||
              snapshot.pull.headSha !== current.pull.headSha ||
              snapshot.reviewUpdatedAt !== current.reviewUpdatedAt ||
              snapshot.run?.graphGeneratedAt !== current.run?.graphGeneratedAt ||
              snapshot.perspectives.length !== current.perspectives.length ||
              !current.perspectives.every((p) => snapshot.perspectives.some((next) => next.id === p.id)) ||
              (snapshot.run?.revision ?? 0) < (current.run?.revision ?? 0)) return prev;
          let refreshed = snapshot;
          // A stream event can arrive after this GET began. Keep those newer results.
          for (const [id, analysis] of Object.entries(current.analyses ?? {})) {
            if (!snapshot.analyses?.[id] || analysis !== captured.analyses?.[id]) {
              refreshed = {
                ...mergeAnalyzedPerspective(refreshed, analysis.perspective),
                analyses: { ...refreshed.analyses, [id]: analysis },
                uniqueFindings: undefined,
              };
            }
          }
          return { ...prev, board: refreshed };
        });
      } catch {
        // A missed live snapshot must not interrupt the stream; the next poll retries.
      } finally {
        rec.livePromise = null;
      }
    })();
    return rec.livePromise;
  }

  /** Abort any in-flight run and reload the clean board from scratch. */
  reset(featureId: string, api: ReviewBoardRunApi): void {
    this.autoScheduled.add(featureId);
    const rec = this.record(featureId);
    rec.runToken += 1;
    rec.timingToken += 1;
    this.bulkQueue = this.bulkQueue.filter((job) => job.featureId !== featureId);
    rec.controller?.abort();
    rec.controller = null;
    rec.state = {
      ...EMPTY_STATE,
      // Keep the current board visible until the reload lands, and preserve the
      // reviewer's sign-off and finding decisions — resetting the AI run must
      // not discard human decisions.
      board: rec.state.board,
      signoff: rec.state.signoff,
      resolutions: rec.state.resolutions,
      publications: rec.state.publications,
      resolutionReasons: rec.state.resolutionReasons,
    };
    this.emit(featureId);
    void this.load(featureId, api, true);
    void api.settleReviewBoardQueue?.(featureId).catch((error) => {
      this.setPrep(featureId, { active: false, message: '', error: messageOf(error, 'Could not cancel the saved review queue entry.') });
    });
  }

  /**
   * Take the latest from the remote before analysing: re-provision the PR
   * worktree to the current remote head, then poll until the change graph has
   * rebuilt (analysis reads the change graph, so it must be `ready` first).
   * Returns `true` on success, `false` if the reviewer should not proceed
   * (aborted by a newer run, or the pull/rebuild failed — surfaced via `prep`).
   */
  /**
   * How many perspectives to review in parallel this pass: the warm-pool
   * capacity so ready metasessions are all put to work, or one-at-a-time when
   * the pool status can't be read (or warm pools are off).
   */
  private async resolveConcurrency(api: ReviewBoardRunApi): Promise<number> {
    const status = await api.getMetaPools?.();
    return metaConcurrency(status);
  }

  /**
   * A per-run concurrency getter for {@link mapWithDynamicConcurrency} that is
   * resilient to a *starved* pool poll. The fan-out turns and the periodic
   * `/meta/pools` poll compete for the same handful of browser sockets, so under
   * load the poll can hang or time out. If every failure collapsed the target to
   * {@link FALLBACK_CONCURRENCY}, one unlucky poll would erase capacity we had
   * already discovered and stall further scale-up. Instead we remember the last
   * successfully observed width and return it on failure, so a transient starved
   * poll never shrinks the intent — the next poll that gets through can still
   * grow the fan-out.
   */
  private concurrencyGetter(api: ReviewBoardRunApi): () => Promise<number> {
    let lastGood = FALLBACK_CONCURRENCY;
    return async () => {
      try {
        lastGood = await this.resolveConcurrency(api);
      } catch {
        // Keep the last known width; do not collapse discovered capacity.
      }
      return lastGood;
    };
  }

  private async takeLatest(
    featureId: string,
    api: ReviewBoardRunApi,
    refreshRemote = true,
  ): Promise<boolean> {
    const rec = this.record(featureId);
    rec.controller?.abort();
    rec.controller = null;
    const token = (rec.runToken += 1);
    const isStale = () => this.record(featureId).runToken !== token;
    this.update(featureId, (prev) => ({ ...prev, running: false }));

    this.setPrep(featureId, {
      active: true,
      message: refreshRemote ? 'Fetching the latest from the remote…' : 'Waiting for change evidence…',
      error: null,
    });
    try {
      if (refreshRemote) await api.pullLatestPrReview(featureId);
      if (isStale()) return false;
      this.setPrep(featureId, {
        active: true,
        message: 'Rebuilding the change graph…',
        error: null,
      });
      const startedAt = Date.now();
      const deadline = startedAt + PREP_TIMEOUT_MS;
      let recovered = false;
      for (;;) {
        if (isStale()) return false;
        const review = await api.getPrReview(featureId);
        if (isStale()) return false;
        const status = review.changeGraph.status;
        if (status === 'ready') break;
        if (status === 'failed') {
          const message = review.changeGraph.failure?.message;
          if (!recovered && api.retryPrReviewStep && (
            message === 'Background analysis cancelled during app shutdown.' ||
            message === 'Interrupted by a restart before it finished. Retry to regenerate.'
          )) {
            recovered = true;
            this.setPrep(featureId, { active: true, message: 'Resuming change evidence interrupted by app shutdown...', error: null });
            await api.retryPrReviewStep(featureId, 'changeGraph');
            continue;
          }
          throw new Error(
            review.changeGraph.failure?.message ??
              'The change graph failed to rebuild.',
          );
        }
        if (Date.now() > deadline) {
          throw new Error('Timed out waiting for the change graph to rebuild.');
        }
        // Large PRs build big reference graphs (hundreds of nodes), so surface
        // the elapsed time to make clear the rebuild is still progressing.
        const elapsed = Math.round((Date.now() - startedAt) / 1000);
        this.setPrep(featureId, {
          active: true,
          message: `Rebuilding the change graph… (${elapsed}s)`,
          error: null,
        });
        await new Promise((r) => setTimeout(r, PREP_POLL_MS));
      }
      this.setPrep(featureId, IDLE_PREP);
      return true;
    } catch (error) {
      if (isStale() || isAbort(error)) return false;
      this.setPrep(featureId, {
        active: false,
        message: '',
        error: messageOf(error, 'Failed to take the latest from the remote.'),
      });
      return false;
    }
  }

  /** Replace the take-latest prep phase and notify subscribers. */
  private setPrep(featureId: string, prep: PrepPhase): void {
    this.update(featureId, (prev) => ({
      ...prev, prep,
      preparationTiming: prep.active
        ? (prev.prep.active ? prev.preparationTiming : {
          startedAt: prev.timing?.finishedAt === null && prev.preparationTiming
            ? prev.preparationTiming.startedAt : Date.now(),
          finishedAt: null,
        })
        : (prev.preparationTiming && prev.preparationTiming.finishedAt === null
          ? { ...prev.preparationTiming, finishedAt: Date.now() } : prev.preparationTiming),
    }));
  }

  /** Clear a lingering take-latest error (e.g. when the reviewer retries). */
  clearPrepError(featureId: string): void {
    this.update(featureId, (prev) =>
      prev.prep.error ? { ...prev, prep: IDLE_PREP } : prev,
    );
  }

  /**
   * Run the sequential, self-healing analysis over every perspective. Safe to
   * call repeatedly — a fresh call supersedes any prior run (aborting it) so the
   * "Analyze with AI" button always starts a clean pass. When `takeLatest` is
   * set, the PR worktree is re-provisioned to the latest remote head (and the
   * change graph rebuilt) before the pass begins.
   */
  async analyze(
    featureId: string,
    api: ReviewBoardRunApi,
    opts: { takeLatest?: boolean; waitForGraph?: boolean; fresh?: boolean; reviewOptions?: ReviewOptions } = {},
  ): Promise<void> {
    if (this.removed.has(featureId)) return;
    this.autoScheduled.add(featureId);
    const rec = this.record(featureId);
    const token = ++rec.timingToken;
    this.bulkQueue = this.bulkQueue.filter((job) => job.featureId !== featureId);
    this.update(featureId, (prev) => ({
      ...prev, queued: false, preparationTiming: null, timing: { startedAt: Date.now(), finishedAt: null },
    }));
    try {
      await this.runAnalysis(featureId, api, opts, token);
    } finally {
      if (rec.timingToken === token) {
        this.update(featureId, (prev) => ({
          // Only reset/removal clear timing, and both supersede this token.
          ...prev, timing: { ...prev.timing!, finishedAt: Date.now() },
        }));
        if (!rec.controller?.signal.aborted) {
          if (!this.removed.has(featureId)) {
            const settled = reviewSettledNotification(featureId, rec.state);
            if (settled) notify(settled);
          }
          try { await api.settleReviewBoardQueue?.(featureId); }
          catch (error) { this.setPrep(featureId, { active: false, message: '', error: messageOf(error, 'Could not save review queue status.') }); }
        }
      }
    }
  }

  private async runAnalysis(
    featureId: string,
    api: ReviewBoardRunApi,
    opts: { takeLatest?: boolean; waitForGraph?: boolean; fresh?: boolean; reviewOptions?: ReviewOptions },
    timingToken: number,
  ): Promise<void> {
    if (opts.takeLatest && !(await this.takeLatest(featureId, api))) return;
    if (!opts.takeLatest && opts.waitForGraph !== false && !(await this.takeLatest(featureId, api, false))) return;
    if (this.record(featureId).timingToken !== timingToken) return;
    this.setPrep(featureId, {
      active: true,
      message: opts.fresh ? 'Preparing review context and repository guidance…' : 'Loading captured review evidence…',
      error: null,
    });
    try {
      if (opts.fresh) {
        if (!api.configureReviewBoard) throw new Error('Review options are unavailable. Reload the app before rerunning.');
        await api.configureReviewBoard(featureId, opts.reviewOptions ?? {});
        if (this.record(featureId).timingToken !== timingToken) return;
      }
      // Keep preparation visible until the authoritative board is loaded.
      await this.load(featureId, api, true);
    } catch (error) {
      if (this.record(featureId).timingToken !== timingToken) return;
      this.setPrep(featureId, { active: false, message: '', error: messageOf(error, 'Could not prepare a fresh review.') });
      return;
    } finally {
      if (this.record(featureId).timingToken === timingToken && this.record(featureId).state.prep.active) {
        this.setPrep(featureId, IDLE_PREP);
      }
    }
    const rec = this.record(featureId);
    if (rec.timingToken !== timingToken) return;
    const board = rec.state.board;
    if (!board || rec.state.loadError) return;
    const ids = board.perspectives.map((p) => p.id);

    // A fresh full pass re-rates every perspective, so any prior human sign-off
    // (and the PR sign-off) is stale — clear it so the reviewer re-confirms.
    this.updateSignoff(featureId, (prev) =>
      clearPerspectivesReviewed(prev, ids),
    );

    rec.controller?.abort();
    const controller = new AbortController();
    rec.controller = controller;
    const token = (rec.runToken += 1);

    this.update(featureId, (prev) => ({
      ...prev,
      analyzed: true,
      running: true,
      progress: Object.fromEntries(
        ids.map((id) => [
          id,
          {
            status: 'pending',
            skipReason: null,
            checked: null,
            rationale: [],
            checks: [],
            error: null,
            attempt: 0,
          },
        ]),
      ),
    }));

    const isStale = () => this.record(featureId).runToken !== token ||
      this.record(featureId).timingToken !== timingToken;

    // Server-side fan-out: one streamed request drives the whole parallel pass.
    // The backend owns the run (preparation included), so a dropped stream is
    // reattached rather than treated as a failure; per-lens retries happen
    // server-side.
    let outcome: { status?: ReviewRun['status'] } | null = null;
    try {
      outcome = await this.followRun(featureId, api, true, controller, isStale,
        (event) => this.applyRunEvent(featureId, ids, board.run?.id, isStale, event));
    } catch (error) {
      // A genuine start failure (not a lost connection) isn't tied to any single
      // lens, so surface it on every perspective still waiting rather than
      // leaving them stuck on their spinners.
      if (!isStale() && !isAbort(error)) {
        const message = messageOf(
          error,
          'The review stream ended unexpectedly. Please retry.',
        );
        const progress = this.record(featureId).state.progress;
        for (const [id, p] of Object.entries(progress)) {
          if (p.status === 'pending' || p.status === 'analyzing') {
            this.setProgress(featureId, id, {
              status: 'error',
              skipReason: null,
              checked: null,
              rationale: [],
              checks: [],
              error: message,
              attempt: 0,
            });
          }
        }
      }
    }
    await this.settleRun(featureId, api, controller, isStale, outcome);
  }

  /** Apply one streamed run event to the store. Throws on a start failure or a foreign event. */
  private applyRunEvent(
    featureId: string,
    ids: readonly string[],
    runId: string | undefined,
    isStale: () => boolean,
    event: Exclude<ReviewBoardPerspectiveEvent, { type: 'done' }>,
  ): void {
    if (isStale() || event.type === 'heartbeat' || event.type === 'phase') return;
    if (event.type === 'capacity') {
      this.update(featureId, (prev) => ({ ...prev, capacity: event.state === 'ready' ? null : event }));
      return;
    }
    if (event.type === 'failed' && !event.perspectiveId) {
      throw new Error(event.error || 'Review could not start. Check change evidence and retry.');
    }
    const eventId = event.type === 'analyzed' ? event.analysis.perspectiveId : event.perspectiveId;
    if (!ids.includes(eventId)) throw new Error(`Review stream returned an unknown perspective: ${eventId}`);
    if (event.type === 'analyzed' && runId && event.analysis.runId !== runId) {
      throw new Error('Review stream returned results for a different run. Reload the latest review.');
    }
    const blank = { skipReason: null, checked: null, rationale: [], checks: [] };
    if (event.type === 'analyzing') {
      const prev = this.record(featureId).state.progress[event.perspectiveId];
      this.setProgress(featureId, event.perspectiveId, {
        ...blank, status: 'analyzing', error: null, attempt: 1,
        transport: event.transport ?? (prev?.status === 'retrying' ? prev.transport : null) ?? null,
      });
      return;
    }
    if (event.type === 'retrying') {
      this.setProgress(featureId, event.perspectiveId, {
        ...blank, status: 'retrying', error: null, attempt: event.attempt,
        failureClass: event.failureClass, transport: event.transport ?? null,
      });
      return;
    }
    if (event.type === 'analyzed') {
      const result = event.analysis;
      this.update(featureId, (prev) => ({
        ...prev,
        board: {
          ...mergeAnalyzedPerspective(prev.board!, result.perspective),
          analyses: { ...prev.board!.analyses, [result.perspectiveId]: result },
          uniqueFindings: undefined,
        },
      }));
      this.setProgress(featureId, result.perspectiveId, {
        status: result.skipped ? 'skipped' : 'done',
        skipReason: result.skipReason,
        checked: result.summary,
        rationale: result.rationale,
        checks: result.checks,
        error: null,
        attempt: 0,
        transport: result.transport ?? null,
      });
      return;
    }
    this.setProgress(featureId, event.perspectiveId, {
      ...blank,
      status: 'error',
      error: event.error || 'This perspective could not be analysed.',
      attempt: 0,
      failureClass: event.failureClass ?? null,
    });
  }

  /**
   * Follow a server-owned run over its NDJSON stream. `start` sends the
   * start-or-attach POST until it provably reached the server (an OK response
   * or any event); later attempts use the GET reattach stream, which never
   * starts work. The idle watchdog is armed only once a request has left the
   * client request lane, so a start queued behind other long streams is never
   * mistaken for a lost one. A lost connection (network error, gateway 5xx, or
   * no event — not even a heartbeat — for STREAM_IDLE_MS after sending) never
   * fails a perspective: the store shows
   * `reconnecting`, refreshes the board and reattaches with exponential backoff
   * (capped at RECONNECT_MAX_MS) for as long as the run is followed. Resolves
   * with the run's `done` status, or null when superseded; rethrows a genuine
   * start failure.
   */
  private async followRun(
    featureId: string,
    api: ReviewBoardRunApi,
    start: boolean,
    controller: AbortController,
    isStale: () => boolean,
    onEvent: (event: Exclude<ReviewBoardPerspectiveEvent, { type: 'done' }>) => void,
  ): Promise<{ status?: ReviewRun['status'] } | null> {
    let startPending = start;
    for (let attempt = 0; ; attempt += 1) {
      // Aborted when the sent stream goes quiet for too long; the run's own controller cancels it too.
      const stream = new AbortController();
      const signal = AbortSignal.any([controller.signal, stream.signal]);
      const abort = () => stream.abort();
      let idle: ReturnType<typeof setTimeout> | undefined;
      const arm = () => {
        clearTimeout(idle);
        idle = setTimeout(abort, STREAM_IDLE_MS);
      };
      const posting = startPending;
      const reached = () => { if (posting) startPending = false; };
      const outcome: { done?: { status?: ReviewRun['status'] } } = {};
      const handle = (event: ReviewBoardPerspectiveEvent): void => {
        arm();
        reached();
        if (this.record(featureId).state.reconnecting) this.update(featureId, (prev) => ({ ...prev, reconnecting: null }));
        if (event.type === 'done') outcome.done = { status: event.status };
        else onEvent(event);
      };
      const hooks: StreamHooks = { onSent: arm, onResponse: reached };
      try {
        await (posting
          ? api.analyzeReviewBoardPerspectives(featureId, handle, signal, hooks)
          : api.streamReviewBoardRun!(featureId, handle, signal, hooks));
        // Without a reattach endpoint the end of the stream is the end of the run.
        if (outcome.done || !api.streamReviewBoardRun) return outcome.done ?? {};
      } catch (error) {
        if (isStale() || controller.signal.aborted) return null;
        if (!api.streamReviewBoardRun || !(stream.signal.aborted || isConnectionLoss(error))) throw error;
      } finally {
        clearTimeout(idle);
      }
      if (isStale()) return null;
      this.update(featureId, (prev) => ({
        ...prev, reconnecting: { attempt: attempt + 1, since: prev.reconnecting?.since ?? Date.now() },
      }));
      await new Promise((resolve) => setTimeout(resolve, Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** attempt)));
      if (isStale()) return null;
      await this.refreshLive(featureId, api);
    }
  }

  /** Close a followed run: flag perspectives that never reported, then reload the authoritative board. */
  private async settleRun(
    featureId: string,
    api: ReviewBoardRunApi,
    controller: AbortController,
    isStale: () => boolean,
    outcome: { status?: ReviewRun['status'] } | null,
  ): Promise<void> {
    if (isStale()) return;
    const message = outcome?.status === 'interrupted'
      ? 'The review was interrupted before this perspective finished. Retry the review to resume it.'
      : outcome?.status === 'cancelled'
        ? 'Review cancelled before this perspective completed.'
        // Cancelling always supersedes this run, so a live run was not aborted.
        : 'The review stream ended without a result for this perspective. Retry the review.';
    for (const [id, progress] of Object.entries(this.record(featureId).state.progress)) {
      if (progress.status === 'pending' || progress.status === 'analyzing' || progress.status === 'retrying') {
        this.setProgress(featureId, id, { ...progress, status: 'error', error: message });
      }
    }
    this.update(featureId, (prev) => ({ ...prev, running: false, reconnecting: null, capacity: null }));
    if (!controller.signal.aborted) await this.load(featureId, api);
  }

  /**
   * Follow a run the backend is already executing (opened from another window,
   * or resumed after a restart) without starting anything.
   */
  private watch(featureId: string, api: ReviewBoardRunApi): void {
    const rec = this.record(featureId);
    const board = rec.state.board;
    const key = `${board?.run?.id}:${board?.run?.revision}`;
    if (!api.streamReviewBoardRun || !board || rec.state.running || rec.state.prep.active || rec.state.queued ||
        rec.idleRun === key) return;
    rec.controller?.abort();
    const controller = new AbortController();
    rec.controller = controller;
    const token = (rec.runToken += 1);
    const isStale = () => this.record(featureId).runToken !== token;
    const ids = board.perspectives.map((p) => p.id);
    this.update(featureId, (prev) => ({
      ...prev, analyzed: true, running: true,
      progress: Object.fromEntries(ids.map((id) => [id, prev.progress[id] ?? {
        status: 'pending', skipReason: null, checked: null, rationale: [], checks: [], error: null, attempt: 0,
      }])),
    }));
    void this.followRun(featureId, api, false, controller, isStale,
      (event) => this.applyRunEvent(featureId, ids, board.run?.id, isStale, event))
      .catch((): { status?: ReviewRun['status'] } => ({}))
      .then((outcome) => {
        // Nothing to follow (or it failed): don't re-follow this revision on every reload.
        if (outcome?.status === undefined || outcome.status === 'running') rec.idleRun = key;
        return this.settleRun(featureId, api, controller, isStale, outcome);
      });
  }

  /**
   * Analyze a single perspective on demand, leaving every other perspective's
   * rating and findings untouched. The backend reads the latest persisted PR
   * review on each call, so this always re-rates against the current state. Used
   * when the reviewer asks to (re)analyze just the perspective they are looking
   * at rather than the whole board.
   */
  async analyzeOne(
    featureId: string,
    perspectiveId: string,
    api: ReviewBoardRunApi,
    opts: { takeLatest?: boolean } = {},
  ): Promise<void> {
    if (this.removed.has(featureId)) return;
    if (this.record(featureId).state.prep.active || this.record(featureId).state.queued) return;
    if (opts.takeLatest && !(await this.takeLatest(featureId, api))) return;
    const rec = this.record(featureId);
    if (!opts.takeLatest && !rec.state.running && !(await this.takeLatest(featureId, api, false))) return;
    if (!rec.state.board) return;

    // Re-rating this perspective invalidates its human sign-off (and the PR's).
    this.updateSignoff(featureId, (prev) =>
      clearPerspectivesReviewed(prev, [perspectiveId]),
    );

    // Every path that aborts a controller also replaces or supersedes it.
    const controller = rec.controller ?? new AbortController();
    rec.controller = controller;
    const token = rec.runToken;
    const isStale = () => this.record(featureId).runToken !== token;

    this.update(featureId, (prev) => ({
      ...prev,
      analyzed: true,
      running: true,
    }));
    this.setProgress(featureId, perspectiveId, {
      status: 'pending',
      skipReason: null,
      checked: null,
      rationale: [],
      checks: [],
      error: null,
      attempt: 0,
    });

    try {
      const result = await runWithRetry(
        async (attempt) => {
          this.setProgress(featureId, perspectiveId, {
            status: attempt > 1 ? 'retrying' : 'analyzing',
            skipReason: null,
            checked: null,
            rationale: [],
            checks: [],
            error: null,
            attempt,
          });
          return await api.analyzeReviewBoardPerspective(
            featureId,
            perspectiveId,
            controller.signal,
          );
        },
        {
          attempts: MAX_ATTEMPTS,
          delay: (ms) => new Promise((r) => setTimeout(r, ms)),
          backoffMs: (attempt) => RETRY_BACKOFF_MS * attempt,
          cancelled: () => isStale() || controller.signal.aborted,
          shouldRetry: (error) => !isAbort(error),
        },
      );
      if (!isStale()) {
        this.update(featureId, (prev) => ({
          ...prev,
          board: { ...mergeAnalyzedPerspective(prev.board!, result.perspective),
            analyses: { ...prev.board!.analyses, [result.perspectiveId]: result }, uniqueFindings: undefined },
        }));
        this.setProgress(featureId, perspectiveId, {
          status: result.skipped ? 'skipped' : 'done',
          skipReason: result.skipReason,
          checked: result.summary,
          rationale: result.rationale,
          checks: result.checks,
          error: null,
          attempt: 0,
        });
      }
    } catch (error) {
      if (!isStale()) {
        this.setProgress(featureId, perspectiveId, {
          status: 'error',
          skipReason: null,
          checked: null,
          rationale: [],
          checks: [],
          error: isAbort(error) ? 'Review cancelled before this perspective completed.' :
            messageOf(error, 'This perspective could not be analysed.'),
          attempt: 0,
        });
      }
    }

    if (!isStale()) {
      this.update(featureId, (prev) => ({
        ...prev, running: Object.values(prev.progress).some((p) =>
          p.status === 'pending' || p.status === 'analyzing' || p.status === 'retrying'),
      }));
      if (!this.record(featureId).state.running && !controller.signal.aborted) await this.load(featureId, api);
    }
  }

  /** Re-run only the perspectives that ended in an error (self-heal retry). */
  async retryFailed(
    featureId: string,
    api: ReviewBoardRunApi,
    opts: { includeIncomplete?: boolean } = {},
  ): Promise<void> {
    if (this.removed.has(featureId)) return;
    const rec = this.record(featureId);
    if (rec.state.prep.active || rec.state.queued) return;
    const failed = opts.includeIncomplete
      ? (rec.state.board?.perspectives ?? [])
        .filter((perspective) => rec.state.progress[perspective.id]?.status !== 'done')
        .map((perspective) => perspective.id)
      : Object.entries(rec.state.progress)
      .filter(([, p]) => p.status === 'error')
      .map(([id]) => id);
    if (failed.length === 0) return;
    if (rec.state.board?.run) {
      if (!rec.state.running) await this.analyze(featureId, api);
      return;
    }
    if (!rec.state.running && !(await this.takeLatest(featureId, api, false))) return;

    // Every path that aborts a controller also replaces or supersedes it.
    const controller = rec.controller ?? new AbortController();
    rec.controller = controller;
    const token = rec.runToken;
    const isStale = () => this.record(featureId).runToken !== token;

    this.update(featureId, (prev) => ({
      ...prev,
      running: true,
      progress: {
        ...prev.progress,
        ...Object.fromEntries(
          failed.map((id) => [
            id,
            {
            status: 'pending',
            skipReason: null,
            checked: null,
            rationale: [],
            checks: [],
            error: null,
            attempt: 0,
          },
          ]),
        ),
      },
    }));

    await mapWithDynamicConcurrency(
      failed,
      this.concurrencyGetter(api),
      // The worker checks cancellation immediately before starting each item.
      async (id) => {
      try {
        const result = await runWithRetry(
          async (attempt) => {
            this.setProgress(featureId, id, {
              status: attempt > 1 ? 'retrying' : 'analyzing',
              skipReason: null,
              checked: null,
              rationale: [],
              checks: [],
              error: null,
              attempt,
            });
            return await api.analyzeReviewBoardPerspective(
              featureId,
              id,
              controller.signal,
            );
          },
          {
            attempts: MAX_ATTEMPTS,
            delay: (ms) => new Promise((r) => setTimeout(r, ms)),
            backoffMs: (attempt) => RETRY_BACKOFF_MS * attempt,
            cancelled: () => isStale() || controller.signal.aborted,
            shouldRetry: (error) => !isAbort(error),
          },
        );
        if (isStale()) return;
        this.update(featureId, (prev) => ({
          ...prev,
          board: { ...mergeAnalyzedPerspective(prev.board!, result.perspective),
            analyses: { ...prev.board!.analyses, [result.perspectiveId]: result }, uniqueFindings: undefined },
        }));
        this.setProgress(featureId, id, {
          status: result.skipped ? 'skipped' : 'done',
          skipReason: result.skipReason,
          checked: result.summary,
          rationale: result.rationale,
          checks: result.checks,
          error: null,
          attempt: 0,
        });
      } catch (error) {
        if (isStale()) return;
        this.setProgress(featureId, id, {
          status: 'error',
          skipReason: null,
          checked: null,
          rationale: [],
          checks: [],
          error: isAbort(error) ? 'Review cancelled before this perspective completed.' :
            messageOf(error, 'This perspective could not be analysed.'),
          attempt: 0,
        });
      }
      },
      { cancelled: isStale },
    );

    if (!isStale()) {
      this.update(featureId, (prev) => ({
        ...prev, running: Object.values(prev.progress).some((p) =>
          p.status === 'pending' || p.status === 'analyzing' || p.status === 'retrying'),
      }));
      if (!this.record(featureId).state.running && !controller.signal.aborted) await this.load(featureId, api);
    }
  }

  /**
   * Apply a rating change the review agent proposed during a discussion. The
   * agent only returns one once it is convinced by concrete evidence, so this
   * re-rates the perspective, refreshes its "what was checked" summary and
   * verdict rationale, and records the justification for the audit trail. A
   * change for an unknown perspective is ignored.
   */
  applyRatingChange(
    featureId: string,
    change: ReviewBoardRatingChange,
  ): void {
    const rec = this.record(featureId);
    const existing = rec.state.progress[change.perspectiveId];
    if (!rec.state.board || !existing) return;
    this.update(featureId, (prev) => ({
      ...prev,
      board: applyAgentRatingChange(prev.board!, change),
      progress: {
        ...prev.progress,
        [change.perspectiveId]: {
          ...existing,
          checked: change.summary,
          rationale: change.rationale,
          agentAdjustment: { justification: change.justification },
        },
      },
    }));
  }
}

/** The app-wide singleton — one live run per feature, shared across mounts. */
export function createReviewBoardRunStore(): ReviewBoardRunStore {
  return new ReviewBoardRunStore();
}

/** The app-wide singleton — one live run per feature, shared across mounts. */
export const reviewBoardRunStore = createReviewBoardRunStore();
