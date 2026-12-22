'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createOwnedProcessControl, createDesktopOwnedProcessControl } = require('../force-restart.cjs');

const proc = (pid, ppid, createdAt, name = `p${pid}`, commandLine = '') => ({ pid, ppid, createdAt, name, commandLine });

function harness({ listings, backendPid = 200, ledgerEntries = [], killSurvivors, verifyTimeoutMs = 5000, budgetMs = Infinity } = {}) {
  const events = [];
  const records = [];
  let clock = 0;
  let listCount = 0;
  const ledger = {
    loaded: 0,
    pruned: [],
    recorded: [],
    async load() { this.loaded++; return ledgerEntries; },
    entries: () => ledgerEntries,
    async prune(processes) { events.push('prune'); this.pruned.push(processes); },
    async record(processes, pid, launchId) { events.push('record'); this.recorded.push({ processes, pid, launchId }); },
    async forgetLaunch(launchId) { events.push(`forget:${launchId}`); },
  };
  const control = createOwnedProcessControl({
    list: async () => {
      const next = listings[Math.min(listCount, listings.length - 1)];
      listCount++;
      events.push('list');
      if (next instanceof Error) throw next;
      return { processes: next, listerPid: 999 };
    },
    killer: {
      async killPlan(plan) { events.push(`kill:${plan.roots.map((r) => r.pid).join(',')}`); },
      killSurvivors: killSurvivors ?? (async (survivors) => { events.push(`retry:${survivors.map((s) => s.pid).join(',')}`); }),
    },
    ledger,
    signatures: ['C:\\app\\backend\\dist\\main.js'],
    selfPid: 100,
    platform: 'win32',
    getBackendPid: () => backendPid,
    record: (entry) => { events.push(`log:${entry.kind}`); records.push(entry); },
    report: (message) => events.push(`report:${message}`),
    // Budget waits (startup reaping) never elapse unless a test asks for it.
    sleep: (ms) => (ms >= budgetMs ? new Promise(() => {}) : Promise.resolve(clock += ms)),
    now: () => clock,
    verifyTimeoutMs,
    verifyPollMs: 500,
  });
  return { control, events, records, ledger };
}

const live = [
  proc(100, 10, 50, 'electron.exe'),
  proc(101, 100, 60, 'electron.exe'),
  proc(200, 100, 70, 'node.exe'),
  proc(201, 200, 80, 'copilot.exe'),
  proc(300, 10, 40, 'copilot.exe'),
];
const dead = [proc(100, 10, 50, 'electron.exe'), proc(101, 100, 60, 'electron.exe'), proc(300, 10, 40, 'copilot.exe')];

test('force restart lists, kills, verifies, prunes the ledger, then logs — in that order', async () => {
  const h = harness({ listings: [live, dead] });
  const result = await h.control.terminate({ kind: 'force-restart', reason: 'menu' });
  assert.deepEqual(h.events, ['list', 'kill:200', 'list', 'prune', 'log:force-restart']);
  assert.deepEqual(result, { kind: 'force-restart', reason: 'menu', listed: true, targeted: 2, killed: 2, survivors: [] });
  assert.deepEqual(h.records[0], {
    kind: 'force-restart', reason: 'menu', listed: true, killed: 2,
    roots: [{ pid: 200, name: 'node.exe', reason: 'backend' }], survivors: [],
  });
  assert.equal(h.ledger.loaded, 1);
  assert.deepEqual(h.ledger.pruned, [dead]);
});

test('survivors are retried once, polled for a bounded time and reported', async () => {
  const h = harness({ listings: [live], verifyTimeoutMs: 1200 });
  const result = await h.control.terminate({ kind: 'force-quit', reason: 'renderer' });
  assert.deepEqual(h.events.filter((e) => e.startsWith('retry')), ['retry:200,201']);
  assert.equal(h.events.filter((e) => e === 'list').length, 5);
  assert.equal(result.killed, 0);
  assert.deepEqual(result.survivors, [{ pid: 200, name: 'node.exe' }, { pid: 201, name: 'copilot.exe' }]);
  assert.deepEqual(h.records[0].survivors, result.survivors);
  // A survivor retry that fails is ignored; the verification still settles.
  const failing = harness({ listings: [live, live, dead], killSurvivors: async () => { throw new Error('denied'); } });
  assert.equal((await failing.control.terminate({ kind: 'force-restart', reason: 'x' })).killed, 2);
});

test('when listing is impossible the backend tree is still ended by PID and the gap is logged', async () => {
  const h = harness({ listings: [new Error('powershell blocked')] });
  const result = await h.control.terminate({ kind: 'force-restart', reason: 'menu' });
  assert.deepEqual(h.events, ['list', 'report:process listing failed (force-restart): powershell blocked', 'kill:200', 'log:force-restart']);
  assert.equal(result.listed, false);
  assert.equal(result.targeted, 0);
  const none = harness({ listings: [new Error('x')], backendPid: null });
  await none.control.terminate({ kind: 'force-quit', reason: 'menu' });
  assert.ok(none.events.includes('kill:'));
});

test('a failing kill and failing verification listings are absorbed', async () => {
  const h = harness({ listings: [live, new Error('busy')], verifyTimeoutMs: 0 });
  h.control; // eslint-friendly no-op
  const result = await createOwnedProcessControl({
    list: async () => { throw new Error('never'); },
    killer: { killPlan: async () => { throw new Error('access denied'); }, killSurvivors: async () => {} },
    ledger: h.ledger, signatures: [], selfPid: 1, platform: 'win32', getBackendPid: () => 5,
    record: () => {}, report: (m) => h.events.push(`report:${m}`),
  }).terminate({ kind: 'force-quit', reason: 'r' });
  assert.equal(result.listed, false);
  assert.ok(h.events.includes('report:ending processes failed: access denied'));
  const verify = await h.control.terminate({ kind: 'force-quit', reason: 'r' });
  assert.deepEqual(verify.survivors.map((s) => s.pid), [200, 201]);
});

test('startup reaping ends only earlier-run leftovers and logs only when it found some', async () => {
  const leftovers = [
    proc(100, 10, 50, 'electron.exe'),
    proc(400, 90, 30, 'node.exe', 'node C:\\app\\backend\\dist\\main.js'),
    proc(401, 400, 31, 'copilot.exe'),
    proc(410, 1, 33, 'agency.exe'),
  ];
  const h = harness({ listings: [leftovers, [leftovers[0]]], backendPid: 200, ledgerEntries: [{ pid: 410, createdAt: 33 }], budgetMs: 6000 });
  const result = await h.control.reapLeftovers({ budgetMs: 6000 });
  assert.deepEqual(h.events, ['list', 'kill:410,400', 'list', 'prune', 'log:startup-reap']);
  assert.equal(result.killed, 3);
  assert.equal(h.records[0].reason, 'clean start');

  const clean = harness({ listings: [[proc(100, 10, 50)]], budgetMs: 6000 });
  const nothing = await clean.control.reapLeftovers({ budgetMs: 6000 });
  assert.equal(nothing.targeted, 0);
  assert.deepEqual(clean.records, []);
  const blind = harness({ listings: [new Error('x')], budgetMs: 6000 });
  await blind.control.reapLeftovers({ budgetMs: 6000 });
  assert.equal(blind.records.length, 1);
});

test('startup reaping never holds startup past its budget and never rejects', async () => {
  let release;
  const slow = createOwnedProcessControl({
    list: () => new Promise((resolve) => { release = resolve; }),
    killer: { killPlan: async () => {}, killSurvivors: async () => {} },
    ledger: { load: async () => [], entries: () => [], prune: async () => {} },
    signatures: [], selfPid: 1, platform: 'win32', getBackendPid: () => null, record: () => {},
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5))),
  });
  assert.equal(await slow.reapLeftovers({ budgetMs: 6000 }), null);
  release({ processes: [], listerPid: null });
  const reports = [];
  const broken = createOwnedProcessControl({
    list: async () => ({ processes: [], listerPid: null }),
    killer: { killPlan: async () => {}, killSurvivors: async () => {} },
    ledger: { load: async () => { throw new Error('disk'); }, entries: () => [] },
    signatures: [], selfPid: 1, platform: 'win32', getBackendPid: () => null, record: () => {},
    report: (m) => reports.push(m),
    sleep: () => new Promise(() => {}),
  });
  assert.equal(await broken.reapLeftovers({ budgetMs: 1 }), null);
  assert.deepEqual(reports, ['startup reaping failed: disk']);
});

test('snapshots record the live backend tree, never overlap and never throw', async () => {
  const h = harness({ listings: [live] });
  const first = h.control.snapshot({ launchId: 'L1' });
  assert.equal(h.control.snapshot({ launchId: 'L1' }), first);
  await first;
  assert.deepEqual(h.ledger.recorded.map((r) => [r.pid, r.launchId]), [[200, 'L1']]);
  await h.control.snapshot();
  assert.deepEqual(h.ledger.recorded.at(-1).launchId, null);

  const idle = harness({ listings: [live], backendPid: null });
  await idle.control.snapshot({ launchId: 'L' });
  assert.deepEqual(idle.events, []);
  const blind = harness({ listings: [new Error('x')] });
  await blind.control.snapshot({ launchId: 'L' });
  assert.deepEqual(blind.ledger.recorded, []);
  const reports = [];
  const broken = createOwnedProcessControl({
    list: async () => ({ processes: [], listerPid: null }), killer: {},
    ledger: { load: async () => { throw new Error('disk'); } },
    signatures: [], selfPid: 1, platform: 'win32', getBackendPid: () => 5, record: () => {},
    report: (m) => reports.push(m),
  });
  await broken.snapshot();
  assert.deepEqual(reports, ['ledger snapshot failed: disk']);
});

test('a confirmed launch is forgotten; ledger failures are reported', async () => {
  const h = harness({ listings: [live] });
  await h.control.forgetLaunch('L1');
  assert.deepEqual(h.events, ['forget:L1']);
  const reports = [];
  const broken = createOwnedProcessControl({
    list: async () => ({ processes: [] }), killer: {},
    ledger: { forgetLaunch: async () => { throw new Error('locked'); } },
    signatures: [], selfPid: 1, platform: 'win32', getBackendPid: () => null, record: () => {},
    report: (m) => reports.push(m),
  });
  await broken.forgetLaunch('L');
  assert.deepEqual(reports, ['ledger update failed: locked']);
});

test('production wiring lists, kills and persists through the injected IO only', async () => {
  const execCalls = [];
  const files = new Map();
  const control = createDesktopOwnedProcessControl({
    platform: 'win32',
    env: { SystemRoot: 'C:\\Windows' },
    execFile: (file, args, _options, callback) => {
      execCalls.push(file);
      callback(null, /powershell/i.test(file) ? JSON.stringify([
        { ProcessId: 100, ParentProcessId: 10, Name: 'electron.exe', CreationDate: 50 },
        { ProcessId: 200, ParentProcessId: 100, Name: 'node.exe', CreationDate: 70 },
      ]) : '');
      return { pid: 999 };
    },
    kill: () => assert.fail('Windows never signals'),
    fs: {
      readFile: async () => { throw Object.assign(new Error('none'), { code: 'ENOENT' }); },
      mkdir: async () => {},
      writeFile: async (file, body) => files.set(file, body),
      rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from); },
    },
    ledgerFile: 'C:\\data\\owned-processes.json',
    signatures: [],
    selfPid: 100,
    getBackendPid: () => 200,
    record: () => {},
    report: () => {},
  });
  await control.snapshot({ launchId: 'L1' });
  assert.deepEqual(JSON.parse(files.get('C:\\data\\owned-processes.json')).entries.map((e) => e.pid), [200]);
  assert.match(execCalls[0], /powershell\.exe$/i);
});
