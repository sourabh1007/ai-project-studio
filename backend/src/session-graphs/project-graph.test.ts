import { describe, expect, it } from 'vitest';
import { impactChain, isProjectFile, parseProjectReferences, projectImpact, projectName, type ScannedProject } from './project-graph.js';
import { buildChangeExplanationPrompt, buildImpactExplanationPrompt, parseBulletLists } from './explain-prompts.js';

describe('project references', () => {
  it('resolves relative references and skips MSBuild properties and outside paths', () => {
    const xml = `<Project>
      <ItemGroup>
        <ProjectReference Include="..\\Core\\Core.csproj" />
        <ProjectReference Condition="x" Include = "../Shared/Shared.csproj"></ProjectReference>
        <ProjectReference Include="$(RepoRoot)\\Tools\\Tools.csproj" />
        <ProjectReference Include="..\\..\\..\\Outside\\Outside.csproj" />
        <ProjectReference Include="  " />
        <ProjectReference Include="..\\Core\\Core.csproj" />
      </ItemGroup>
    </Project>`;
    expect(parseProjectReferences(xml, 'Product/Api/Api.csproj')).toEqual(['Product/Core/Core.csproj', 'Product/Shared/Shared.csproj', '*/Tools/Tools.csproj']);
    expect(parseProjectReferences('<ProjectReference Include="$(A)\\$(B)" /><ProjectReference Include="$(A)\\..\\x.csproj" />', 'App.csproj')).toEqual([]);
    expect(parseProjectReferences('<ProjectReference Include=".." />', 'App.csproj')).toEqual([]);
    expect(isProjectFile('a/B.fsproj')).toBe(true);
    expect(isProjectFile('a/b.cs')).toBe(false);
    expect(projectName('src/Cosmos.Compute.Tests.csproj')).toBe('Cosmos.Compute.Tests');
  });
});

describe('projectImpact', () => {
  const projects: ScannedProject[] = [
    { path: 'src/Core/Core.csproj', references: [] },
    { path: 'src/Api/Api.csproj', references: ['src/core/core.csproj', 'src/Missing/Missing.csproj'] },
    { path: 'src/Host/Host.csproj', references: ['src/Api/Api.csproj', 'src/Api/Api.csproj'] },
    { path: 'test/Core.Tests/Core.Tests.csproj', references: ['src/Core/Core.csproj'] },
    { path: 'src/Far/Far.csproj', references: ['src/Host/Host.csproj'] },
    { path: 'src/Unrelated/Unrelated.csproj', references: [] },
  ];

  it('maps changed files to their deepest project and walks dependents breadth-first', () => {
    const impact = projectImpact(projects, ['src/Core/Thing.cs', 'src/Core/Sub/Deep.cs', 'docs/readme.md'], { maxDepth: 2, maxNodes: 10 });
    expect(impact.projects.map((project) => [project.name, project.role, project.depth, project.via])).toEqual([
      ['Core', 'changed', 0, null],
      ['Api', 'impacted', 1, 'src/Core/Core.csproj'],
      ['Core.Tests', 'impacted', 1, 'src/Core/Core.csproj'],
      ['Host', 'impacted', 2, 'src/Api/Api.csproj'],
    ]);
    expect(impact.projects[0]).toMatchObject({ changedFiles: ['src/Core/Thing.cs', 'src/Core/Sub/Deep.cs'], dependents: 2, test: false });
    expect(impact.projects[2].test).toBe(true);
    expect(impact.edges).toEqual([
      { from: 'src/Api/Api.csproj', to: 'src/Core/Core.csproj' },
      { from: 'test/Core.Tests/Core.Tests.csproj', to: 'src/Core/Core.csproj' },
      { from: 'src/Host/Host.csproj', to: 'src/Api/Api.csproj' },
    ]);
    expect(impact).toMatchObject({ totalProjects: 6, hiddenImpacted: 0, unmappedFiles: ['docs/readme.md'] });
    expect(impactChain(impact, 'src/Host/Host.csproj')).toEqual(['Core', 'Api', 'Host']);
    expect(impactChain(impact, 'nope')).toEqual([]);
  });

  it('keeps every changed project but caps impacted ones, and lets a root project own loose files', () => {
    const impact = projectImpact(projects, ['src/Core/a.cs', 'src/Unrelated/b.cs'], { maxDepth: 5, maxNodes: 3 });
    expect(impact.projects.map((project) => project.name)).toEqual(['Core', 'Unrelated', 'Api']);
    expect(impact.hiddenImpacted).toBe(3);
    const rooted = projectImpact([{ path: 'Root.csproj', references: [] }], ['any/file.cs'], { maxDepth: 1, maxNodes: 5 });
    expect(rooted.projects.map((project) => project.changedFiles)).toEqual([['any/file.cs']]);
    expect(projectImpact(projects, [], { maxDepth: 2, maxNodes: 5 }).projects).toEqual([]);
  });

  it('keeps only dependents whose code uses a changed type, linked to the nearest kept project', () => {
    const impact = projectImpact(projects, ['src/Core/Thing.cs'], { maxDepth: 5, maxNodes: 10 }, {
      symbols: ['Thing', 'Widget'],
      files: [
        { path: 'src/Host/Startup.cs', symbol: 'Thing' },
        { path: 'src/Host/Jobs/Run.cs', symbol: 'Widget' },
        { path: 'src/Far/Far.cs', symbol: 'Thing' },
        { path: 'src/Core/Other.cs', symbol: 'Thing' },
        { path: 'outside.cs', symbol: 'Thing' },
      ],
    });
    // Api and Core.Tests reference Core but never mention a changed type.
    expect(impact.projects.map((project) => [project.name, project.depth, project.via, project.uses, project.usageFiles])).toEqual([
      ['Core', 0, null, [], 0],
      ['Host', 2, 'src/Core/Core.csproj', ['Thing', 'Widget'], 2],
      ['Far', 3, 'src/Host/Host.csproj', ['Thing'], 1],
    ]);
    expect(impact.edges).toEqual([
      { from: 'src/Host/Host.csproj', to: 'src/Core/Core.csproj' },
      { from: 'src/Far/Far.csproj', to: 'src/Host/Host.csproj' },
    ]);
    expect(impact.symbols).toEqual(['Thing', 'Widget']);
    expect(impactChain(impact, 'src/Far/Far.csproj')).toEqual(['Core', 'Host', 'Far']);
  });
});

describe('explanation prompts', () => {
  it('builds bounded, bullet-only prompts', () => {
    const change = buildChangeExplanationPrompt({ path: 'a.cs', status: 'modified', patch: 'x'.repeat(50), related: ['b.cs'], maxChars: 10 });
    expect(change).toContain('a.cs (modified)');
    expect(change).toContain('connected to in the change: b.cs');
    expect(change).toContain('"whatItDoes"');
    expect(change).toContain('… (truncated)');
    expect(buildChangeExplanationPrompt({ path: 'a.png', status: 'added', patch: ' ', related: [], maxChars: 100 }))
      .toContain('(no textual diff: binary, renamed or too large)');

    const impacted = buildImpactExplanationPrompt({
      project: 'Host', role: 'impacted', chain: ['Core', 'Api', 'Host'], dependents: 1, test: true, uses: ['Thing', 'Widget'],
      changes: [{ path: 'src/Core/a.cs', status: 'modified', patch: '+x' }, { path: 'src/Core/b.cs', status: 'added', patch: '' }], maxChars: 100,
    });
    expect(impacted).toContain('through: Core → Api → Host, and its code uses this changed code: Thing, Widget.');
    expect(impacted).toContain('It is a test project.');
    expect(impacted).toContain('### src/Core/b.cs (added)\n(no textual diff)');
    const changed = buildImpactExplanationPrompt({
      project: 'Core', role: 'changed', chain: ['Core'], dependents: 0, test: false, uses: [], changes: [{ path: 'a.cs', status: 'modified', patch: 'y'.repeat(20) }], maxChars: 5,
    });
    expect(changed).toContain('The project Core contains changed files.');
    expect(changed).not.toContain('test project');
  });

  it('parses JSON bullet lists, cleaning markers and capping length, with a line fallback', () => {
    const text = 'Sure!\n{"whatItDoes": ["- Handles requests", 3, "  "], "whatChanged": ["1. Adds retry", "a", "b", "c", "d", "e"]}\nThanks';
    expect(parseBulletLists(text, ['whatItDoes', 'whatChanged'] as const)).toEqual({
      whatItDoes: ['Handles requests'],
      whatChanged: ['Adds retry', 'a', 'b', 'c', 'd'],
    });
    expect(parseBulletLists('- one\n* two\nplain\n{broken', ['impact', 'risks'] as const)).toEqual({ impact: ['one', 'two'], risks: [] });
    expect(parseBulletLists('{"other": ["x"]}\n- fallback', ['impact'] as const)).toEqual({ impact: ['fallback'] });
    expect(parseBulletLists('{"impact": "not a list"}', ['impact'] as const)).toEqual({ impact: [] });
    expect(parseBulletLists('{not json}\n- kept', ['impact'] as const)).toEqual({ impact: ['kept'] });
  });

  it('visits a project reached through two paths once (diamond dependency)', () => {
    const diamond = projectImpact([
      { path: 'Core/Core.csproj', references: [] },
      { path: 'Left/Left.csproj', references: ['Core/Core.csproj'] },
      { path: 'Right/Right.csproj', references: ['Core/Core.csproj'] },
      { path: 'Top/Top.csproj', references: ['Left/Left.csproj', 'Right/Right.csproj'] },
    ], ['Core/x.cs'], { maxDepth: 3, maxNodes: 10 });
    expect(diamond.projects.map((project) => [project.name, project.depth])).toEqual([['Core', 0], ['Left', 1], ['Right', 1], ['Top', 2]]);
    expect(diamond.edges.filter((edge) => edge.from === 'Top/Top.csproj')).toHaveLength(2);
  });
});

describe('property-based project references', () => {
  it('resolves $(Root)-style references by unique path suffix', () => {
    const scanned: ScannedProject[] = [
      { path: 'Product/Cosmos/Core/Core.csproj', references: [] },
      { path: 'Product/Cosmos/Api/Api.csproj', references: ['*/Cosmos/Core/Core.csproj', '*/Shared/Util.csproj', '*/Missing/Missing.csproj'] },
      { path: 'Product/A/Shared/Util.csproj', references: [] },
      { path: 'Product/B/Shared/Util.csproj', references: [] },
      { path: 'Core.csproj', references: [] },
      { path: 'Root/Host.csproj', references: ['*/Core.csproj'] },
    ];
    const impact = projectImpact(scanned, ['Product/Cosmos/Core/x.cs'], { maxDepth: 2, maxNodes: 10 });
    expect(impact.projects.map((project) => project.name)).toEqual(['Core', 'Api']);
    expect(impact.edges).toEqual([{ from: 'Product/Cosmos/Api/Api.csproj', to: 'Product/Cosmos/Core/Core.csproj' }]);
    // `*/Core.csproj` matches two projects named Core.csproj, so it stays unresolved.
    expect(projectImpact(scanned, ['Core.csproj'], { maxDepth: 2, maxNodes: 10 }).projects.map((project) => project.name)).toEqual(['Core']);
  });
});