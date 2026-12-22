'use strict';

/**
 * Desktop-owned control over every process the backend started.
 *
 * Works without the backend's cooperation, so it still functions when the
 * backend is frozen: it lists processes itself, ends the computed targets,
 * re-lists until they are gone (bounded), records the outcome and keeps the
 * owned-process ledger current. All OS access is injected.
 */

const {
  computeKillTargets,
  createProcessLedger,
  createProcessLister,
  createTreeKiller,
  survivingTargets,
} = require('./process-ledger.cjs');

const VERIFY_TIMEOUT_MS = 5000;
const VERIFY_POLL_MS = 500;
const LIST_TIMEOUT_MS = 10000;
const SURVIVOR_LIMIT = 20;

const defaultSleep = (ms) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  timer.unref?.();
});

function summarize(process) {
  return { pid: process.pid, name: process.name };
}

/**
 * @param {object} deps
 * @param {() => Promise<{ processes: object[], listerPid: number|null }>} deps.list
 * @param {{ killPlan(plan): Promise<void>, killSurvivors(list): Promise<void> }} deps.killer
 * @param {ReturnType<typeof createProcessLedger>} deps.ledger
 * @param {string[]} deps.signatures
 * @param {number} deps.selfPid
 * @param {string} deps.platform
 * @param {() => number|null} deps.getBackendPid
 * @param {(entry: object) => void} deps.record Durable log (desktop-supervisor.log).
 * @param {(message: string) => void} [deps.report] Diagnostic output.
 */
function createOwnedProcessControl({
  list, killer, ledger, signatures, selfPid, platform, getBackendPid, record, report = () => {},
  sleep = defaultSleep, now = () => Date.now(), verifyTimeoutMs = VERIFY_TIMEOUT_MS, verifyPollMs = VERIFY_POLL_MS,
}) {
  let snapshotting = null;

  async function listSafely(context) {
    try {
      return await list();
    } catch (error) {
      report(`process listing failed (${context}): ${error?.message ?? error}`);
      return null;
    }
  }

  function plan(listing, backendPid) {
    return computeKillTargets({
      processes: listing.processes,
      backendPid,
      ledger: ledger.entries(),
      signatures,
      selfPid,
      protectedPids: [listing.listerPid],
      platform,
    });
  }

  /**
   * Ends the backend tree, live ledger entries and orphaned app processes,
   * then verifies. Never throws. When listing is impossible it still ends the
   * backend's tree by PID, which the OS walks itself on Windows.
   */
  async function terminate({ kind, reason, backendPid = getBackendPid() }) {
    await ledger.load();
    const listing = await listSafely(kind);
    const killPlan = listing
      ? plan(listing, backendPid)
      : {
          roots: backendPid == null ? [] : [{ pid: backendPid, name: 'backend', createdAt: null, reason: 'backend', tree: true }],
          targets: [],
        };
    try {
      await killer.killPlan(killPlan);
    } catch (error) {
      report(`ending processes failed: ${error?.message ?? error}`);
    }
    let survivors = [];
    let latest = null;
    if (killPlan.targets.length) {
      const deadline = now() + verifyTimeoutMs;
      let retried = false;
      for (;;) {
        latest = await listSafely(`${kind} verification`);
        survivors = latest ? survivingTargets(killPlan, latest.processes) : killPlan.targets;
        if (!survivors.length || now() >= deadline) break;
        if (!retried) {
          retried = true;
          await killer.killSurvivors(survivors).catch(() => {});
        }
        await sleep(verifyPollMs);
      }
    }
    if (latest) await ledger.prune(latest.processes);
    const result = {
      kind,
      reason,
      listed: listing !== null,
      targeted: killPlan.targets.length,
      killed: Math.max(0, killPlan.targets.length - survivors.length),
      survivors: survivors.slice(0, SURVIVOR_LIMIT).map(summarize),
    };
    if (killPlan.targets.length || !listing || kind !== 'startup-reap') {
      record({
        kind,
        reason,
        listed: result.listed,
        killed: result.killed,
        roots: killPlan.roots.slice(0, SURVIVOR_LIMIT).map((root) => ({ ...summarize(root), reason: root.reason })),
        survivors: result.survivors,
      });
    }
    return result;
  }

  return {
    terminate,

    /**
     * Ends leftovers from earlier runs before a backend is started. Bounded by
     * `budgetMs`; resolves `null` if the budget elapses first (the work keeps
     * going in the background and is still logged).
     */
    reapLeftovers({ budgetMs }) {
      const work = terminate({ kind: 'startup-reap', reason: 'clean start', backendPid: null })
        .catch((error) => {
          report(`startup reaping failed: ${error?.message ?? error}`);
          return null;
        });
      return Promise.race([work, sleep(budgetMs).then(() => null)]);
    },

    /** Records the current backend tree in the ledger. Never overlaps or throws. */
    snapshot({ launchId = null } = {}) {
      if (snapshotting) return snapshotting;
      snapshotting = (async () => {
        try {
          const backendPid = getBackendPid();
          if (backendPid == null) return;
          await ledger.load();
          const listing = await listSafely('ledger snapshot');
          if (listing) await ledger.record(listing.processes, backendPid, launchId);
        } catch (error) {
          report(`ledger snapshot failed: ${error?.message ?? error}`);
        } finally {
          snapshotting = null;
        }
      })();
      return snapshotting;
    },

    /** A cooperatively confirmed shutdown proves that launch's tree is gone. */
    async forgetLaunch(launchId) {
      try {
        await ledger.forgetLaunch(launchId);
      } catch (error) {
        report(`ledger update failed: ${error?.message ?? error}`);
      }
    },
  };
}

/** Production wiring of the listing, killing and ledger IO. */
function createDesktopOwnedProcessControl({
  platform, env, execFile, kill, fs, ledgerFile, signatures, selfPid, getBackendPid, record, report,
}) {
  return createOwnedProcessControl({
    list: createProcessLister({ platform, execFile, env, timeoutMs: LIST_TIMEOUT_MS }),
    killer: createTreeKiller({ platform, execFile, kill, env }),
    ledger: createProcessLedger({ file: ledgerFile, fs, report }),
    signatures,
    selfPid,
    platform,
    getBackendPid,
    record,
    report,
  });
}

module.exports = { createOwnedProcessControl, createDesktopOwnedProcessControl, VERIFY_TIMEOUT_MS };
