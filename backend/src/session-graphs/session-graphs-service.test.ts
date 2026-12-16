import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotFoundError } from '../kernel/error-types.js';
import type { MetaRequest } from '../meta/meta-runner.js';
import type { BuiltChangeGraph } from '../pr-review/change-graph-builder.js';
import type { PreviewEntries } from '../working-changes/working-changes-contract.js';
import { createWorkingGitAdapter } from '../working-changes/working-changes-fs-adapter.js';
import { symbolLabel, type ChangedSymbol } from './change-symbols.js';
import { sessionGraphsDefaults } from './config.js';
import { createProjectLister } from './project-lister.js';
import { createSessionGraphsService } from './session-graphs-service.js';
import type { SessionGraphsDeps } from './session-graphs-contract.js';

const preview = (patch = '+x'): PreviewEntries => ({
  root: 'C:/repo', branch: 'users/me/fix', base: 'origin/main',
  entries: [
    { path: 'src/Core/Thing.cs', status: 'modified', patch },
    { path: 'src/Core/New.cs', status: 'added', patch: '+new' },
  ],
});

const graph = (): BuiltChangeGraph => ({
  projects: [{ id: 'core', name: 'Core', path: 'src/Core' }],
  nodes: ['src/Core/Thing.cs', 'src/Core/New.cs'].map((path) => ({
    path, projectId: 'core', module: null, category: 'code' as const, kind: 'changed' as const, changeKind: 'modified' as const,
    diff: '', whatItDoes: 'No description was produced for this file.', whatChanged: 'No change summary was produced.', review: [],
  })),
  edges: [{ from: 'src/Core/New.cs', to: 'src/Core/Thing.cs', calls: [] }, { from: 'src/Core/New.cs', to: 'src/Core/Thing.cs', calls: [] }],
});

function setup(overrides: Partial<SessionGraphsDeps> = {}) {
  let now = 1000;
  const deps = {
    preview: vi.fn(async (_sessionId: string): Promise<PreviewEntries> => preview()),
    featureOf: vi.fn((id: string) => (id === 's1' ? 'f1' : null)),
    buildChangeGraph: vi.fn(async (_input: unknown): Promise<BuiltChangeGraph> => graph()),
    listProjects: vi.fn(async (_root: string) => ({ signature: 'v1', paths: ['src/Core/Core.csproj', 'src/Api/Api.csproj', 'src/Host/Host.csproj'] })),
    readText: vi.fn(async (_root: string, _path: string): Promise<string | null> => null),
    findUsages: vi.fn(async (_root: string, symbols: readonly ChangedSymbol[]) => symbols.flatMap((symbol) => [
      { path: 'src/Api/Use.cs', symbol: symbolLabel(symbol) }, { path: 'src/Host/Use.cs', symbol: symbolLabel(symbol) },
    ])),
    scanProjects: vi.fn(async (_input: unknown) => [
      { path: 'src/Core/Core.csproj', references: [] as string[] },
      { path: 'src/Api/Api.csproj', references: ['src/Core/Core.csproj'] },
      { path: 'src/Host/Host.csproj', references: ['src/Api/Api.csproj'] },
    ]),
    ai: { runDetailed: vi.fn(async (_request: MetaRequest) => ({ text: '{"whatItDoes": ["Holds things"], "whatChanged": ["Adds x"], "impact": ["API changes"], "risks": ["Callers break"], "verify": ["Run Api tests"]}', sessionId: 'meta' })) },
    config: { ...sessionGraphsDefaults, maxPromptChars: 1000 },
    now: () => now,
  };
  Object.assign(deps, overrides);
  return { deps, service: createSessionGraphsService(deps as unknown as SessionGraphsDeps), tick: (ms: number) => { now += ms; } };
}

describe('session graphs service', () => {
  it('reclaims only unused caches, protects in-flight work, and recomputes explanations after eviction', async () => {
    const h = setup();
    expect(h.service.releaseUnusedCaches!(1000)).toBe(false);
    await h.service.explainChange('s1', 'src/Core/Thing.cs');
    await h.service.codeGraph('s1');
    h.tick(2000);
    expect(h.service.releaseUnusedCaches!(2000)).toBe(true);
    await h.service.explainChange('s1', 'src/Core/Thing.cs');
    expect(h.deps.ai.runDetailed).toHaveBeenCalledTimes(2);
    let finish!: (value: BuiltChangeGraph) => void;
    h.deps.buildChangeGraph.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    h.deps.preview.mockResolvedValue(preview('+new patch'));
    const running = h.service.changeGraph('s1');
    await Promise.resolve();
    h.tick(2000);
    expect(h.service.releaseUnusedCaches!(4000)).toBe(false);
    finish(graph()); await running;
    expect(h.service.releaseUnusedCaches!(4000)).toBe(true);
  });
  it('builds the change graph once per diff and shows cached explanations on the blocks', async () => {
    const { deps, service } = setup();
    const first = await service.changeGraph('s1');
    expect(first).toMatchObject({ root: 'C:/repo', branch: 'users/me/fix', base: 'origin/main' });
    expect(deps.buildChangeGraph).toHaveBeenCalledWith({ worktreePath: 'C:/repo', entries: preview().entries });
    await service.changeGraph('s1');
    expect(deps.buildChangeGraph).toHaveBeenCalledTimes(1);

    const explanation = await service.explainChange('s1', 'src/Core/Thing.cs');
    expect(explanation).toEqual({ path: 'src/Core/Thing.cs', whatItDoes: ['Holds things'], whatChanged: ['Adds x'] });
    const request = deps.ai.runDetailed.mock.calls[0][0];
    expect(request).toMatchObject({ featureId: 'f1', originSessionId: 's1', cwd: 'C:/repo', scope: 'internal', noTools: true, label: 'Change graph · explain src/Core/Thing.cs' });
    expect(request.prompt).toContain('connected to in the change: src/Core/New.cs.');
    await service.explainChange('s1', 'src/Core/Thing.cs');
    expect(deps.ai.runDetailed).toHaveBeenCalledTimes(1);
    const explained = await service.changeGraph('s1');
    expect(explained.nodes[0]).toMatchObject({ whatItDoes: '- Holds things', whatChanged: '- Adds x' });
    expect(explained.nodes[1].whatItDoes).toBe('No description was produced for this file.');

    deps.preview.mockResolvedValue(preview('+y'));
    await service.changeGraph('s1');
    expect(deps.buildChangeGraph).toHaveBeenCalledTimes(2);
  });

  it('retries failed graphs and explanations, and reports unknown files and sessions', async () => {
    const { deps, service } = setup();
    deps.buildChangeGraph.mockRejectedValueOnce(new Error('worker crashed'));
    await expect(service.changeGraph('s1')).rejects.toThrow('worker crashed');
    await expect(service.changeGraph('s1')).resolves.toMatchObject({ nodes: expect.any(Array) });

    deps.ai.runDetailed.mockRejectedValueOnce(new Error('model busy'));
    await expect(service.explainChange('s1', 'src/Core/New.cs')).rejects.toThrow('model busy');
    await expect(service.explainChange('s1', 'src/Core/New.cs')).resolves.toMatchObject({ whatItDoes: ['Holds things'] });
    await expect(service.explainChange('s1', 'missing.cs')).rejects.toThrow(/not part of this session's change/);
    await expect(service.explainChange('gone', 'src/Core/New.cs')).rejects.toBeInstanceOf(NotFoundError);

    const unrelated = setup();
    unrelated.deps.buildChangeGraph.mockRejectedValue(new Error('no graph'));
    await expect(unrelated.service.explainChange('s1', 'src/Core/Thing.cs')).resolves.toMatchObject({ path: 'src/Core/Thing.cs' });
    expect(unrelated.deps.ai.runDetailed.mock.calls[0][0].prompt).not.toContain('connected to');
  });

  it('builds the code graph from a cached project scan and explains impact along the chain', async () => {
    const { deps, service, tick } = setup();
    deps.preview.mockResolvedValue(preview('+public class Thing'));
    const code = await service.codeGraph('s1');
    expect(code).toMatchObject({ root: 'C:/repo', totalProjects: 3, unmappedFiles: [] });
    expect(code.projects.map((project) => [project.name, project.role, project.depth])).toEqual([['Core', 'changed', 0], ['Api', 'impacted', 1], ['Host', 'impacted', 2]]);
    expect(deps.scanProjects).toHaveBeenCalledWith({ root: 'C:/repo', paths: ['src/Core/Core.csproj', 'src/Api/Api.csproj', 'src/Host/Host.csproj'] });
    await service.codeGraph('s1');
    expect(deps.scanProjects).toHaveBeenCalledTimes(1);

    const impact = await service.explainImpact('s1', 'src/Host/Host.csproj');
    expect(impact).toEqual({ projectId: 'src/Host/Host.csproj', impact: ['API changes'], risks: ['Callers break'], verify: ['Run Api tests'] });
    const prompt = deps.ai.runDetailed.mock.calls[0][0].prompt as string;
    expect(prompt).toContain('through: Core → Api → Host');
    expect(prompt).toContain('### src/Core/Thing.cs (modified)');
    await service.explainImpact('s1', 'src/Host/Host.csproj');
    expect(deps.ai.runDetailed).toHaveBeenCalledTimes(1);
    await service.explainImpact('s1', 'src/Core/Core.csproj');
    expect(deps.ai.runDetailed.mock.calls[1][0].label).toBe('Code graph · impact on Core');
    await expect(service.explainImpact('s1', 'nope.csproj')).rejects.toThrow(/not in this change's Code graph/);
    await expect(service.explainImpact('gone', 'src/Core/Core.csproj')).rejects.toBeInstanceOf(NotFoundError);

    deps.listProjects.mockResolvedValue({ signature: 'v2', paths: ['src/Core/Core.csproj'] });
    await service.codeGraph('s1');
    expect(deps.scanProjects).toHaveBeenCalledTimes(2);
    tick(sessionGraphsDefaults.projectCacheMs + 1);
    await service.codeGraph('s1');
    expect(deps.scanProjects).toHaveBeenCalledTimes(3);
    deps.scanProjects.mockRejectedValueOnce(new Error('scan failed'));
    tick(sessionGraphsDefaults.projectCacheMs + 1);
    await expect(service.codeGraph('s1')).rejects.toThrow('scan failed');
    await expect(service.codeGraph('s1')).resolves.toMatchObject({ totalProjects: 3 });
  });

  it('searches for the changed members once per change, reading current files and skipping deleted ones', async () => {
    const entries: Array<{ path: string; status: 'modified' | 'added' | 'deleted'; patch: string }> = [
      { path: 'src/Core/Thing.cs', status: 'modified' as const, patch: '@@ -5 +5 @@\n+        return 2;' },
      { path: 'src/Core/Gone.cs', status: 'deleted' as const, patch: '@@ -1 +0,0 @@\n-public class Gone' },
      { path: 'README.md', status: 'modified' as const, patch: '+docs' },
    ];
    const { deps, service, tick } = setup({ preview: vi.fn(async () => ({ root: 'C:/repo', branch: null, base: null, entries: [...entries] })) });
    deps.readText.mockResolvedValue('public class Thing\n{\n    public int Count()\n    {\n        return 2;\n    }\n}');
    deps.findUsages.mockRejectedValueOnce(new Error('grep timed out'));
    await expect(service.codeGraph('s1')).rejects.toThrow('grep timed out');
    const code = await service.codeGraph('s1');
    expect(deps.readText).toHaveBeenCalledWith('C:/repo', 'src/Core/Thing.cs');
    expect(deps.readText).not.toHaveBeenCalledWith('C:/repo', 'src/Core/Gone.cs');
    expect(deps.findUsages).toHaveBeenLastCalledWith('C:/repo', [{ type: 'Thing', member: 'Count', namespace: null }, { type: 'Gone', member: null, namespace: null }]);
    expect(code.symbols).toEqual(['Thing.Count', 'Gone']);
    await service.codeGraph('s1');
    expect(deps.findUsages).toHaveBeenCalledTimes(2);

    // A further edit searches only the code that is new; earlier searches are reused until they expire.
    deps.findUsages.mockResolvedValue([{ path: 'src/Api/Use.cs', symbol: 'Extra' }]);
    entries.push({ path: 'src/Core/Extra.cs', status: 'added' as const, patch: '+public class Extra' });
    const next = await service.codeGraph('s1');
    expect(deps.findUsages).toHaveBeenLastCalledWith('C:/repo', [{ type: 'Extra', member: null, namespace: null }]);
    expect(next.symbols).toEqual(['Thing.Count', 'Gone', 'Extra']);
    expect(next.projects.find((project) => project.name === 'Api')).toMatchObject({ uses: ['Extra', 'Gone', 'Thing.Count'] });
    tick(sessionGraphsDefaults.projectCacheMs + 1);
    entries.splice(1, 1, { path: 'src/Core/More.cs', status: 'added' as const, patch: '+public class More' });
    await service.codeGraph('s1');
    // Expired searches run again; Gone left the change, so its stale search is dropped.
    expect(deps.findUsages.mock.calls.at(-1)![1].map(symbolLabel)).toEqual(['Thing.Count', 'More', 'Extra']);
  });
  it('forgets the oldest explanations beyond its cache size', async () => {
    const entries = Array.from({ length: 502 }, (_, index) => ({ path: `f${index}.cs`, status: 'modified' as const, patch: '+x' }));
    const { deps, service } = setup({ preview: vi.fn(async () => ({ root: 'R', branch: null, base: null, entries })) });
    deps.buildChangeGraph.mockResolvedValue({ projects: [], nodes: [], edges: [] });
    for (const entry of entries) await service.explainChange('s1', entry.path);
    await service.explainChange('s1', 'f0.cs');
    expect(deps.ai.runDetailed).toHaveBeenCalledTimes(503);
  });
});

describe('project lister (real git)', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it('lists tracked project files with a signature that changes when one changes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sg-'));
    roots.push(root);
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@e', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@e' } });
    git('init', '-q', '-b', 'main');
    mkdirSync(join(root, 'src', 'Core'), { recursive: true });
    writeFileSync(join(root, 'src', 'Core', 'Core.csproj'), '<Project />');
    writeFileSync(join(root, 'App.fsproj'), '<Project />');
    writeFileSync(join(root, 'notes.md'), '# notes');
    git('add', '-A');
    const list = createProjectLister(createWorkingGitAdapter(), 30_000);
    const first = await list(root);
    expect(first.paths.sort()).toEqual(['App.fsproj', 'src/Core/Core.csproj']);
    writeFileSync(join(root, 'App.fsproj'), '<Project Sdk="x" />');
    git('add', '-A');
    expect((await list(root)).signature).not.toBe(first.signature);
    await expect(list(join(root, 'missing'))).rejects.toThrow(/Listing the repository's projects failed/);
  });
});
