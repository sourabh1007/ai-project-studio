'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ledgerModule = require('../process-ledger.cjs');

const {
  parseWindowsProcessList, parsePosixProcessList, computeKillTargets, survivingTargets,
  mergeLedgerEntries, createProcessLedger, createProcessLister, createTreeKiller, MAX_LEDGER_ENTRIES,
} = ledgerModule;

const proc = (pid, ppid, createdAt, name = `p${pid}`, commandLine = '') => ({ pid, ppid, createdAt, name, commandLine });

// Desktop (100) under explorer (10); its helpers 101/102; backend 200 with a
// terminal tree; an unrelated user CLI tree; and leftovers of an earlier run.
const RUNTIME = 'C:\\Users\\u\\AppData\\Roaming\\AI Project Studio\\runtime\\';
const ENTRY = 'C:\\app\\backend\\dist\\main.js';
const MCP = 'C:\\app\\backend\\dist\\automation\\mcp\\studio-mcp-server.js';
const signatures = [RUNTIME, ENTRY, MCP];
function world() {
  return [
    proc(10, 1, 1000, 'explorer.exe'),
    proc(100, 10, 5000, 'electron.exe'),
    proc(101, 100, 5100, 'electron.exe', 'electron.exe --type=renderer'),
    proc(102, 100, 5200, 'electron.exe', 'electron.exe --type=gpu-process'),
    proc(200, 100, 6000, 'node.exe', `"${RUNTIME}node-v24.20.0\\node.exe" ${ENTRY}`),
    proc(201, 200, 6100, 'OpenConsole.exe'),
    proc(202, 201, 6200, 'copilot.exe', 'copilot --acp'),
    proc(203, 202, 6300, 'node.exe', `node ${MCP}`),
    // Unrelated: the user's own Copilot terminal, with the studio MCP bridge as a child.
    proc(300, 10, 2000, 'pwsh.exe'),
    proc(301, 300, 2100, 'copilot.exe', 'copilot'),
    proc(302, 301, 2200, 'node.exe', `node ${MCP}`),
    // Earlier run: an orphaned backend (its desktop 90 is gone) and its worker.
    proc(400, 90, 3000, 'node.exe', `"${RUNTIME}node.exe" ${ENTRY}`),
    proc(401, 400, 3100, 'copilot.exe', 'copilot --acp'),
    // Earlier run's worker whose parent PID 410 was reused by a younger process.
    proc(410, 10, 9000, 'notepad.exe', 'notepad.exe'),
    proc(411, 410, 3500, 'agency.exe', 'agency mcp serve'),
  ];
}

const pids = (list) => list.map((item) => item.pid).sort((a, b) => a - b);

test('Windows listings parse arrays, single objects and every PowerShell date shape', () => {
  const array = parseWindowsProcessList(JSON.stringify([
    { ProcessId: 4, ParentProcessId: 0, Name: 'System', CreationDate: null, CommandLine: null },
    { ProcessId: 8, ParentProcessId: 4, Name: 'a.exe', CreationDate: 1700000000123, CommandLine: 'a --x' },
    { ProcessId: 9, ParentProcessId: 4, Name: 'b.exe', CreationDate: '/Date(1700000000456)/' },
    { ProcessId: 10, ParentProcessId: 4, Name: 'c.exe', CreationDate: '2024-01-01T00:00:00.000Z' },
    { ProcessId: 11, ParentProcessId: 4, CreationDate: 'not a date' },
    { ProcessId: 'x' },
  ]));
  assert.deepEqual(array.map((p) => [p.pid, p.ppid, p.createdAt]), [
    [4, 0, null], [8, 4, 1700000000123], [9, 4, 1700000000456], [10, 4, Date.parse('2024-01-01T00:00:00.000Z')], [11, 4, null],
  ]);
  assert.equal(array[1].commandLine, 'a --x');
  assert.equal(array[0].commandLine, '');
  assert.equal(array[4].name, '');
  assert.deepEqual(parseWindowsProcessList(JSON.stringify({ ProcessId: 5, ParentProcessId: 1, Name: 'one' })).map((p) => p.pid), [5]);
  assert.deepEqual(parseWindowsProcessList('  '), []);
  assert.throws(() => parseWindowsProcessList('{broken'));
});

test('POSIX listings parse ps lstart output and skip unparseable lines', () => {
  const list = parsePosixProcessList([
    '    1     0 Mon Dec 21 09:00:00 2026 /sbin/launchd',
    '  512     1 Tue Dec 22 10:15:30 2026 /usr/local/bin/node /app/backend/dist/main.js --flag',
    'garbage',
    '',
  ].join('\n'));
  assert.deepEqual(list.map((p) => [p.pid, p.ppid, p.name]), [[1, 0, 'launchd'], [512, 1, 'node']]);
  assert.equal(list[1].createdAt, Date.parse('Tue Dec 22 10:15:30 2026'));
  assert.equal(list[1].commandLine, '/usr/local/bin/node /app/backend/dist/main.js --flag');
});

test('targets are the backend tree, live ledger entries and orphaned app processes — nothing else', () => {
  const plan = computeKillTargets({
    processes: world(), backendPid: 200, selfPid: 100, protectedPids: [999], platform: 'win32', signatures,
    ledger: [{ pid: 411, createdAt: 3500 }],
  });
  assert.deepEqual(pids(plan.targets), [200, 201, 202, 203, 400, 401, 411]);
  assert.deepEqual(plan.roots.map((r) => [r.pid, r.reason]), [[200, 'backend'], [411, 'ledger'], [400, 'signature']]);
  assert.ok(plan.roots.every((root) => root.tree));
  // The user's own CLI and its studio MCP bridge have a live parent, so they survive.
  for (const pid of [10, 100, 101, 102, 300, 301, 302, 410]) {
    assert.equal(plan.targets.some((t) => t.pid === pid), false, `pid ${pid} must survive`);
  }
  const deep = plan.targets.find((t) => t.pid === 203);
  assert.equal(deep.depth, 3);
  assert.equal(deep.root, 200);
});

test('a reused PID never matches the ledger, and a younger process is never a descendant', () => {
  const processes = world();
  // Same PID, different start time: a different program now owns PID 411.
  const plan = computeKillTargets({
    processes, backendPid: null, selfPid: 100, platform: 'win32', signatures: [],
    ledger: [{ pid: 411, createdAt: 1234 }, { pid: 410, createdAt: 3400 }, { pid: 777, createdAt: 1 }, { pid: 200, createdAt: null }],
  });
  assert.deepEqual(plan.targets, []);
  // PID 410 is a younger notepad, so the older agency 411 is not its child.
  const viaParent = computeKillTargets({
    processes, selfPid: 100, platform: 'win32', signatures: [], ledger: [{ pid: 410, createdAt: 9000 }],
  });
  assert.deepEqual(pids(viaParent.targets), [410]);
});

test('the desktop, its ancestors, its helpers and the lister are never targets', () => {
  const processes = [...world(), proc(500, 100, 7000, 'powershell.exe', 'powershell -Command Get-CimInstance')];
  // Even if a corrupt ledger or a broad signature names them.
  const plan = computeKillTargets({
    processes, backendPid: 200, selfPid: 100, protectedPids: [500, null], platform: 'win32',
    signatures: ['electron.exe', 'powershell'],
    ledger: [{ pid: 100, createdAt: 5000 }, { pid: 10, createdAt: 1000 }, { pid: 101, createdAt: 5100 }, { pid: 500, createdAt: 7000 }],
  });
  for (const pid of [10, 100, 101, 102, 500]) assert.equal(plan.targets.some((t) => t.pid === pid), false);
  assert.deepEqual(pids(plan.targets), [200, 201, 202, 203]);
  // A backend PID naming the desktop itself is refused outright.
  assert.deepEqual(computeKillTargets({ processes, backendPid: 100, selfPid: 100, platform: 'win32' }).targets, []);
});

test('a root whose tree reaches a protected process is ended process by process', () => {
  const processes = [proc(1, 0, 1, 'init'), proc(50, 999, 10, 'node.exe', ENTRY), proc(100, 50, 20, 'electron.exe'), proc(60, 50, 30, 'worker')];
  const plan = computeKillTargets({ processes, selfPid: 100, platform: 'win32', ledger: [{ pid: 60, createdAt: 30 }], signatures: [] });
  assert.deepEqual(pids(plan.targets), [60]);
  // 50 is the desktop's (orphaned) parent, i.e. protected, even though it matches.
  const signed = computeKillTargets({ processes, selfPid: 100, platform: 'win32', signatures: [ENTRY] });
  assert.deepEqual(signed.targets, []);
  const unsafe = computeKillTargets({
    processes: [proc(50, 999, 10, 'node.exe', ENTRY), proc(100, 50, 20, 'electron.exe'), proc(60, 50, 30, 'w')],
    selfPid: 100, platform: 'win32', signatures: [ENTRY], protectedPids: [],
  });
  assert.deepEqual(unsafe.targets, []);
  const noSelf = computeKillTargets({
    processes: [proc(50, 999, 10, 'node.exe', ENTRY), proc(51, 50, 20, 'keep'), proc(52, 50, 30, 'w')],
    protectedPids: [51], platform: 'win32', signatures: [ENTRY],
  });
  assert.deepEqual(pids(noSelf.targets), [50, 52]);
  assert.equal(noSelf.roots[0].tree, false);
});

test('signature matching is case and separator insensitive on Windows only', () => {
  const processes = [proc(70, 69, 5, 'node.exe', 'C:/APP/backend/dist/MAIN.js'), proc(71, 1, 5, 'x', '/app/backend/dist/main.js')];
  assert.deepEqual(pids(computeKillTargets({ processes, platform: 'win32', signatures: [ENTRY] }).targets), [70]);
  assert.deepEqual(pids(computeKillTargets({ processes, platform: 'linux', signatures: ['/app/backend/dist/main.js', ''] }).targets), [71]);
  assert.deepEqual(computeKillTargets({ processes, platform: 'linux', signatures: ['/APP/backend/dist/main.js'] }).targets, []);
});

test('survivors are matched by pid and start time', () => {
  const plan = { targets: [{ pid: 1, createdAt: 10 }, { pid: 2, createdAt: 20 }, { pid: 3, createdAt: 30 }] };
  assert.deepEqual(pids(survivingTargets(plan, [proc(1, 0, 10), proc(2, 0, 99)])), [1]);
});

test('ledger snapshots keep live earlier entries, record the backend tree and stay bounded', () => {
  const previous = [
    { pid: 400, createdAt: 3000, recordedAt: 1 },
    { pid: 411, createdAt: 3499, recordedAt: 1 },
    { pid: 888, createdAt: 1, recordedAt: 1 },
  ];
  const processes = [...world(), proc(204, 200, null, 'unknown-start')];
  const entries = mergeLedgerEntries({ previous, processes, backendPid: 200, launchId: 'L1', now: 50 });
  assert.deepEqual(pids(entries), [200, 201, 202, 203, 400]);
  const backend = entries.find((e) => e.pid === 200);
  assert.equal(backend.launchId, 'L1');
  assert.equal(backend.recordedAt, 50);
  assert.ok(backend.commandSnippet.length <= 160);
  assert.equal(entries.find((e) => e.pid === 201).commandSnippet, undefined);
  assert.deepEqual(pids(mergeLedgerEntries({ previous, processes, now: 50 })), [400]);
  const many = Array.from({ length: MAX_LEDGER_ENTRIES + 50 }, (_, i) => proc(1000 + i, 200, 7000 + i));
  const bounded = mergeLedgerEntries({ previous, processes: [...world(), ...many], backendPid: 200, now: 60, maxEntries: 10 });
  assert.equal(bounded.length, 10);
  assert.ok(bounded.every((e) => e.recordedAt === 60));
});

function memoryFs(initial) {
  const files = new Map(initial ? [['/data/owned-processes.json', initial]] : []);
  const ops = [];
  return {
    files, ops,
    async readFile(file) {
      ops.push(['read', file]);
      if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return files.get(file);
    },
    async mkdir(dir) { ops.push(['mkdir', dir]); },
    async writeFile(file, body) { ops.push(['write', file]); files.set(file, body); },
    async rename(from, to) { ops.push(['rename', from, to]); files.set(to, files.get(from)); files.delete(from); },
    async rm(file) { ops.push(['rm', file]); files.delete(file); },
  };
}

test('the ledger persists atomically, survives restarts and forgets only a confirmed launch', async () => {
  const fs = memoryFs();
  const file = '/data/owned-processes.json';
  const ledger = createProcessLedger({ file, fs, now: () => 77 });
  await ledger.record(world(), 200, 'L1');
  await ledger.flush();
  const write = fs.ops.find((op) => op[0] === 'write');
  assert.match(write[1], /owned-processes\.json\.\d+\.tmp$/);
  assert.deepEqual(fs.ops.find((op) => op[0] === 'rename').slice(1), [write[1], file]);
  assert.deepEqual([...fs.files.keys()], [file]);
  const saved = JSON.parse(fs.files.get(file));
  assert.equal(saved.version, 1);
  assert.deepEqual(pids(saved.entries), [200, 201, 202, 203]);

  // A later launch reads it back and keeps earlier entries until they are dead.
  const next = createProcessLedger({ file, fs: memoryFs(fs.files.get(file)), now: () => 88 });
  await next.load();
  assert.deepEqual(pids(next.entries()), [200, 201, 202, 203]);
  await next.forgetLaunch(null);
  assert.equal(next.entries().length, 4);
  await next.forgetLaunch('other');
  assert.equal(next.entries().length, 4);
  await next.forgetLaunch('L1');
  assert.deepEqual(next.entries(), []);
  await next.prune(world());
  assert.deepEqual(next.entries(), []);
});

test('ledger read and write failures are reported, never thrown', async () => {
  const reports = [];
  const corrupt = createProcessLedger({ file: '/data/owned-processes.json', fs: memoryFs('{nope'), report: (m) => reports.push(m) });
  assert.deepEqual(await corrupt.load(), []);
  assert.match(reports[0], /could not read owned-processes\.json/);
  const wrongShape = createProcessLedger({ file: '/data/owned-processes.json', fs: memoryFs('{"entries":[{"pid":-1},{"pid":5,"createdAt":9},null]}') });
  assert.deepEqual(pids(await wrongShape.load()), [5]);
  assert.deepEqual(await createProcessLedger({ file: '/data/owned-processes.json', fs: memoryFs('{}') }).load(), []);
  const fs = memoryFs();
  fs.rename = async () => { throw new Error('locked'); };
  const failing = createProcessLedger({ file: '/data/owned-processes.json', fs, report: (m) => reports.push(m) });
  await failing.record(world(), 200);
  assert.match(reports.at(-1), /could not write owned-processes\.json: locked/);
  assert.deepEqual([...fs.files.keys()], []);
  delete fs.rm;
  await failing.record(world(), 200);
  assert.equal(reports.length, 3);
});

test('the lister runs one bounded, hidden, asynchronous process query per platform', async () => {
  const calls = [];
  const execFile = (file, args, options, callback) => {
    calls.push({ file, args, options });
    setImmediate(() => callback(null, file === 'ps'
      ? '  7   1 Tue Dec 22 10:15:30 2026 node x'
      : JSON.stringify([{ ProcessId: 7, ParentProcessId: 1, Name: 'node.exe', CreationDate: 5 }])));
    return { pid: 4321 };
  };
  const win = await createProcessLister({ platform: 'win32', execFile, env: { SystemRoot: 'D:\\Win' }, timeoutMs: 1234 })();
  assert.deepEqual(win, { processes: [proc(7, 1, 5, 'node.exe')], listerPid: 4321 });
  assert.equal(calls[0].file, path.win32.join('D:\\Win', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
  assert.deepEqual(calls[0].args.slice(0, 2), ['-NoProfile', '-NonInteractive']);
  assert.match(calls[0].args.at(-1), /Get-CimInstance Win32_Process[\s\S]*ConvertTo-Json -Compress/);
  assert.equal(calls[0].options.timeout, 1234);
  assert.equal(calls[0].options.windowsHide, true);
  const posix = await createProcessLister({ platform: 'darwin', execFile, env: { A: '1' } })();
  assert.equal(posix.processes[0].pid, 7);
  assert.deepEqual(calls[1].args, ['-A', '-o', 'pid=,ppid=,lstart=,args=']);
  assert.deepEqual(calls[1].options.env, { A: '1', LC_ALL: 'C' });
  assert.equal(calls[1].options.timeout, 15000);
  const defaultRoot = createProcessLister({ platform: 'win32', execFile });
  await defaultRoot();
  assert.match(calls[2].file, /^C:\\Windows\\System32\\/);
});

test('lister failures and unparseable output reject so callers can log them', async () => {
  const failing = (_f, _a, _o, callback) => { callback(new Error('timed out')); return {}; };
  await assert.rejects(createProcessLister({ platform: 'win32', execFile: failing })(), /timed out/);
  const garbage = (_f, _a, _o, callback) => { callback(null, '{bad'); return null; };
  await assert.rejects(createProcessLister({ platform: 'win32', execFile: garbage })());
});

test('Windows kills each root tree with taskkill /T /F, and survivors individually', async () => {
  const calls = [];
  const execFile = (file, args, options, callback) => {
    calls.push([file, ...args]);
    assert.equal(options.windowsHide, true);
    callback(args[1] === '2' ? new Error('not found') : null);
  };
  const killer = createTreeKiller({ platform: 'win32', execFile, env: { SYSTEMROOT: 'E:\\W' } });
  await killer.killPlan({
    roots: [{ pid: 1, tree: true }, { pid: 2, tree: true }, { pid: 3, tree: false }],
    targets: [{ pid: 1, root: 1 }, { pid: 3, root: 3 }, { pid: 4, root: 3 }],
  });
  const taskkill = path.win32.join('E:\\W', 'System32', 'taskkill.exe');
  assert.deepEqual(calls, [
    [taskkill, '/PID', '1', '/T', '/F'], [taskkill, '/PID', '2', '/T', '/F'],
    [taskkill, '/PID', '3', '/F'], [taskkill, '/PID', '4', '/F'],
  ]);
  calls.length = 0;
  await killer.killSurvivors([{ pid: 9 }]);
  assert.deepEqual(calls, [[taskkill, '/PID', '9', '/F']]);
  calls.length = 0;
  await createTreeKiller({ platform: 'win32', execFile }).killSurvivors([{ pid: 9 }]);
  assert.match(calls[0][0], /^C:\\Windows\\System32\\taskkill\.exe$/);
});

test('POSIX sends SIGKILL deepest first and tolerates processes that are already gone', async () => {
  const signals = [];
  const kill = (pid, signal) => {
    signals.push([pid, signal]);
    if (pid === 2) throw new Error('ESRCH');
  };
  const killer = createTreeKiller({ platform: 'linux', kill });
  await killer.killPlan({ roots: [], targets: [{ pid: 1, depth: 0 }, { pid: 3, depth: 2 }, { pid: 2, depth: 1 }, { pid: 4 }] });
  assert.deepEqual(signals.map(([pid]) => pid), [3, 2, 1, 4]);
  assert.ok(signals.every(([, signal]) => signal === 'SIGKILL'));
  signals.length = 0;
  await killer.killSurvivors([{ pid: 5 }]);
  assert.deepEqual(signals, [[5, 'SIGKILL']]);
});
