'use strict';

/**
 * Owned-process ledger and kill-target computation.
 *
 * The backend owns a tree of processes the desktop cannot see directly: node-pty
 * terminals, warm ACP workers, MCP servers and the studio MCP bridge. When the
 * backend hangs it can no longer clean them up, and killing only the backend
 * root leaves the rest running (Windows does not kill children with a parent).
 * This module lets the desktop find them on its own:
 *
 * - one bounded, asynchronous OS process listing per call;
 * - a persisted ledger of the backend's descendants (pid + creation time, so a
 *   reused PID never matches), surviving the desktop itself;
 * - a pure computation of which processes may be ended. It only ever selects
 *   the current backend tree, still-alive ledger entries, and orphaned
 *   processes whose command line references this app's runtime, backend entry
 *   or studio MCP server — never the desktop, its helpers or anything else.
 *
 * Everything that touches the OS is injected so it can be tested without
 * spawning or killing real processes.
 */

const path = require('node:path');

const LEDGER_VERSION = 1;
const MAX_LEDGER_ENTRIES = 400;
const COMMAND_SNIPPET_CHARS = 160;
const LIST_TIMEOUT_MS = 15000;
const LIST_MAX_BUFFER = 32 * 1024 * 1024;

// One CIM query; creation time is emitted as epoch milliseconds so the value is
// identical across listings and independent of the PowerShell JSON date format.
const WINDOWS_LIST_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
  'Get-CimInstance Win32_Process | ForEach-Object {',
  '$c=$_.CommandLine; if ($c -and $c.Length -gt 4096) { $c=$c.Substring(0,4096) }',
  '$t=$_.CreationDate',
  '[pscustomobject]@{ ProcessId=[int]$_.ProcessId; ParentProcessId=[int]$_.ParentProcessId; Name=$_.Name;',
  'CreationDate=$(if ($t) { ([DateTimeOffset]$t).ToUnixTimeMilliseconds() } else { $null }); CommandLine=$c }',
  '} | ConvertTo-Json -Compress',
].join('\n');

function toPid(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/** Accepts epoch ms, `/Date(ms)/` (Windows PowerShell 5.1) or an ISO string. */
function toCreatedAt(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !value) return null;
  const legacy = /^\/Date\((-?\d+)\)\/$/.exec(value);
  if (legacy) return Number(legacy[1]);
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function parseWindowsProcessList(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return [];
  const raw = JSON.parse(trimmed);
  const rows = Array.isArray(raw) ? raw : [raw];
  const processes = [];
  for (const row of rows) {
    const pid = toPid(row?.ProcessId);
    if (pid === null) continue;
    processes.push({
      pid,
      ppid: toPid(row.ParentProcessId) ?? 0,
      name: typeof row.Name === 'string' ? row.Name : '',
      createdAt: toCreatedAt(row.CreationDate),
      commandLine: typeof row.CommandLine === 'string' ? row.CommandLine : '',
    });
  }
  return processes;
}

const POSIX_LINE = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/;

/** Parses `ps -A -o pid=,ppid=,lstart=,args=` run with `LC_ALL=C`. */
function parsePosixProcessList(text) {
  const processes = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const match = POSIX_LINE.exec(line);
    if (!match) continue;
    const commandLine = match[4].trim();
    const createdAt = Date.parse(match[3].replace(/\s+/g, ' '));
    processes.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      name: path.posix.basename(commandLine.split(/\s+/)[0] || ''),
      createdAt: Number.isNaN(createdAt) ? null : createdAt,
      commandLine,
    });
  }
  return processes;
}

/**
 * Returns `list()` → `{ processes, listerPid }`. Never synchronous; bounded by
 * `timeoutMs` and output size. Rejects on failure; callers log and continue.
 */
function createProcessLister({ platform, execFile, env = {}, timeoutMs = LIST_TIMEOUT_MS }) {
  const windows = platform === 'win32';
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows';
  const file = windows
    ? path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'ps';
  const args = windows
    ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_LIST_SCRIPT]
    : ['-A', '-o', 'pid=,ppid=,lstart=,args='];
  return function list() {
    return new Promise((resolve, reject) => {
      let child = null;
      child = execFile(file, args, {
        timeout: timeoutMs,
        maxBuffer: LIST_MAX_BUFFER,
        windowsHide: true,
        env: windows ? env : { ...env, LC_ALL: 'C' },
      }, (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        try {
          const processes = windows ? parseWindowsProcessList(stdout) : parsePosixProcessList(stdout);
          resolve({ processes, listerPid: child?.pid ?? null });
        } catch (parseError) {
          reject(parseError);
        }
      });
    });
  };
}

function indexProcesses(processes) {
  const byPid = new Map();
  const children = new Map();
  for (const proc of processes) {
    byPid.set(proc.pid, proc);
    const list = children.get(proc.ppid);
    if (list) list.push(proc);
    else children.set(proc.ppid, [proc]);
  }
  return { byPid, children };
}

/** A recorded parent link is real only if the child started after the parent. */
function isChildOf(child, parent) {
  return child.ppid === parent.pid && child.pid !== parent.pid &&
    child.createdAt != null && parent.createdAt != null && child.createdAt >= parent.createdAt;
}

/** The process at `root` and its live descendants, with depth from the root. */
function collectTree(index, root, skipPid = null) {
  const tree = [];
  const seen = new Set();
  const queue = [{ proc: root, depth: 0 }];
  while (queue.length) {
    const { proc, depth } = queue.shift();
    if (seen.has(proc.pid) || proc.pid === skipPid) continue;
    seen.add(proc.pid);
    tree.push({ proc, depth });
    for (const child of index.children.get(proc.pid) ?? []) {
      if (isChildOf(child, proc)) queue.push({ proc: child, depth: depth + 1 });
    }
  }
  return tree;
}

function sameProcess(a, b) {
  return a != null && b != null && a.pid === b.pid && a.createdAt != null && a.createdAt === b.createdAt;
}

/** True when the process' parent is gone (or its PID now names a younger process). */
function isOrphan(index, proc) {
  if (proc.ppid <= 1) return true;
  const parent = index.byPid.get(proc.ppid);
  if (!parent || parent.pid === proc.pid) return true;
  return parent.createdAt != null && proc.createdAt != null && parent.createdAt > proc.createdAt;
}

function normalizeCommand(text, platform) {
  const value = String(text ?? '');
  return platform === 'win32' ? value.replace(/\//g, '\\').toLowerCase() : value;
}

function matchesSignature(proc, signatures, platform) {
  if (!proc.commandLine) return false;
  const command = normalizeCommand(proc.commandLine, platform);
  return signatures.some((signature) => signature && command.includes(normalizeCommand(signature, platform)));
}

/**
 * Pure: which processes a force restart/quit or a clean start may end.
 *
 * Roots are (1) the current backend, (2) ledger entries whose PID *and*
 * creation time still match, and (3) orphaned processes whose command line
 * references one of this app's signatures. Each root contributes its live
 * descendants. The desktop itself, its ancestors, its own children other than
 * the backend (renderer/GPU/utility helpers, the lister) and `protectedPids`
 * are never selected, whatever matched.
 */
function computeKillTargets({
  processes, backendPid = null, ledger = [], signatures = [], selfPid = null, protectedPids = [], platform,
}) {
  const index = indexProcesses(processes);
  const protectedSet = new Set(protectedPids.filter((pid) => pid != null));
  const self = selfPid == null ? null : index.byPid.get(selfPid);
  if (selfPid != null) protectedSet.add(selfPid);
  if (self) {
    let current = self;
    const visited = new Set();
    while (current && !visited.has(current.pid)) {
      visited.add(current.pid);
      const parent = index.byPid.get(current.ppid);
      if (!parent || isOrphan(index, current)) break;
      protectedSet.add(parent.pid);
      current = parent;
    }
    for (const { proc } of collectTree(index, self, backendPid)) protectedSet.add(proc.pid);
  }

  const roots = [];
  const addRoot = (proc, reason) => {
    if (!proc || protectedSet.has(proc.pid) || roots.some((root) => root.proc.pid === proc.pid)) return;
    roots.push({ proc, reason });
  };
  if (backendPid != null) addRoot(index.byPid.get(backendPid), 'backend');
  for (const entry of ledger) {
    const proc = index.byPid.get(entry.pid);
    if (sameProcess(proc, entry)) addRoot(proc, 'ledger');
  }
  for (const proc of processes) {
    if (matchesSignature(proc, signatures, platform) && isOrphan(index, proc)) addRoot(proc, 'signature');
  }

  const targets = new Map();
  for (const root of roots) {
    for (const { proc, depth } of collectTree(index, root.proc)) {
      // A whole-tree kill would also reach this protected process, so the root
      // must be ended process by process instead.
      if (protectedSet.has(proc.pid)) root.tree = false;
      if (protectedSet.has(proc.pid) || targets.has(proc.pid)) continue;
      targets.set(proc.pid, { ...describe(proc), depth, reason: root.reason, root: root.proc.pid });
    }
  }
  return {
    roots: roots.map(({ proc, reason, tree }) => ({ ...describe(proc), reason, tree: tree !== false })),
    targets: [...targets.values()],
  };
}

function describe(proc) {
  return { pid: proc.pid, ppid: proc.ppid, name: proc.name, createdAt: proc.createdAt };
}

/** Targets from `plan` that are still running in `processes` (same pid + start). */
function survivingTargets(plan, processes) {
  const { byPid } = indexProcesses(processes);
  return plan.targets.filter((target) => sameProcess(byPid.get(target.pid), target));
}

/**
 * Pure: the ledger after one snapshot. Earlier entries survive only while their
 * exact process is still alive; the backend tree is (re)recorded. Bounded,
 * keeping the most recently recorded entries.
 */
function mergeLedgerEntries({ previous = [], processes, backendPid = null, launchId = null, now, maxEntries = MAX_LEDGER_ENTRIES }) {
  const index = indexProcesses(processes);
  const merged = new Map();
  const key = (entry) => `${entry.pid}:${entry.createdAt}`;
  for (const entry of previous) {
    if (sameProcess(index.byPid.get(entry.pid), entry)) merged.set(key(entry), entry);
  }
  const root = backendPid == null ? null : index.byPid.get(backendPid);
  if (root) {
    for (const { proc } of collectTree(index, root)) {
      if (proc.createdAt == null) continue;
      merged.set(key(proc), {
        pid: proc.pid,
        ppid: proc.ppid,
        name: proc.name,
        createdAt: proc.createdAt,
        ...(proc.commandLine ? { commandSnippet: proc.commandLine.slice(0, COMMAND_SNIPPET_CHARS) } : {}),
        ...(launchId ? { launchId } : {}),
        recordedAt: now,
      });
    }
  }
  return [...merged.values()]
    .sort((a, b) => (b.recordedAt ?? 0) - (a.recordedAt ?? 0))
    .slice(0, maxEntries);
}

function isLedgerEntry(entry) {
  return entry && Number.isInteger(entry.pid) && entry.pid > 0 && typeof entry.createdAt === 'number';
}

/**
 * Persists the ledger at `file` (temp + rename). All IO is async and failures
 * are reported, never thrown: a ledger problem must not affect the app.
 * `fs` is `node:fs/promises`-shaped.
 */
function createProcessLedger({ file, fs, now = () => Date.now(), maxEntries = MAX_LEDGER_ENTRIES, report = () => {} }) {
  let entries = null;
  let writes = Promise.resolve();
  let tempCounter = 0;

  async function load() {
    if (entries) return entries;
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
      entries = Array.isArray(parsed?.entries) ? parsed.entries.filter(isLedgerEntry).slice(0, maxEntries) : [];
    } catch (error) {
      if (error?.code !== 'ENOENT') report(`could not read ${path.basename(file)}: ${error?.message ?? error}`);
      entries = [];
    }
    return entries;
  }

  function persist(next) {
    entries = next;
    const body = JSON.stringify({ version: LEDGER_VERSION, updatedAt: now(), entries: next });
    writes = writes.then(async () => {
      const temp = `${file}.${++tempCounter}.tmp`;
      try {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(temp, body, 'utf8');
        await fs.rename(temp, file);
      } catch (error) {
        report(`could not write ${path.basename(file)}: ${error?.message ?? error}`);
        await fs.rm?.(temp, { force: true }).catch(() => {});
      }
    });
    return writes;
  }

  return {
    load,
    entries: () => entries ?? [],
    async record(processes, backendPid, launchId = null) {
      const previous = await load();
      return persist(mergeLedgerEntries({ previous, processes, backendPid, launchId, now: now(), maxEntries }));
    },
    /** Keeps only entries whose exact process is still alive in `processes`. */
    async prune(processes) {
      const previous = await load();
      return persist(mergeLedgerEntries({ previous, processes, now: now(), maxEntries }));
    },
    /** Drops a launch whose cleanup the backend confirmed cooperatively. */
    async forgetLaunch(launchId) {
      const previous = await load();
      if (!launchId) return writes;
      return persist(previous.filter((entry) => entry.launchId !== launchId));
    },
    flush: () => writes,
  };
}

/**
 * Ends the planned processes. Windows: `taskkill /PID <root> /T /F` per root,
 * then `/F` per survivor on `killSurvivors`. POSIX: SIGKILL deepest first.
 */
function createTreeKiller({ platform, execFile, kill, env = {}, timeoutMs = 10000 }) {
  const windows = platform === 'win32';
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows';
  const taskkill = path.win32.join(systemRoot, 'System32', 'taskkill.exe');
  const runTaskkill = (args) => new Promise((resolve) => {
    execFile(taskkill, args, { timeout: timeoutMs, windowsHide: true }, (error) => resolve(!error));
  });
  const signalDeepestFirst = (targets) => {
    for (const target of [...targets].sort((a, b) => (b.depth ?? 0) - (a.depth ?? 0))) {
      try {
        kill(target.pid, 'SIGKILL');
      } catch {
        /* already gone, or not ours to signal */
      }
    }
  };
  return {
    async killPlan(plan) {
      if (!windows) {
        signalDeepestFirst(plan.targets);
        return;
      }
      const individual = new Set();
      for (const root of plan.roots) {
        if (root.tree) await runTaskkill(['/PID', String(root.pid), '/T', '/F']);
        else individual.add(root.pid);
      }
      for (const target of plan.targets) {
        if (individual.has(target.root)) await runTaskkill(['/PID', String(target.pid), '/F']);
      }
    },
    async killSurvivors(survivors) {
      if (!windows) {
        signalDeepestFirst(survivors);
        return;
      }
      for (const survivor of survivors) {
        await runTaskkill(['/PID', String(survivor.pid), '/F']);
      }
    },
  };
}

module.exports = {
  WINDOWS_LIST_SCRIPT,
  MAX_LEDGER_ENTRIES,
  parseWindowsProcessList,
  parsePosixProcessList,
  createProcessLister,
  computeKillTargets,
  survivingTargets,
  mergeLedgerEntries,
  createProcessLedger,
  createTreeKiller,
  isOrphan,
  indexProcesses,
};
