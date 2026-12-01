import { describe, expect, it } from 'vitest';
import { codeGraphWithoutTests, impactPath, layoutProjectGraph, PROJECT_BOX } from './project-graph-layout.js';
import type { ImpactProject } from './types.js';

const project = (id: string, depth: number, via: string | null = null, test = false): ImpactProject => ({
  id, name: id.replace(/\.csproj$/, ''), role: depth === 0 ? 'changed' : 'impacted', depth, via, test, changedFiles: [], dependents: 0, uses: [], usageFiles: 0,
});

describe('layoutProjectGraph', () => {
  const projects = [
    project('Core.csproj', 0),
    project('Util.csproj', 0),
    project('Zed.csproj', 1, 'Util.csproj'),
    project('Api.csproj', 1, 'Core.csproj'),
    project('Api.Tests.csproj', 1, 'Core.csproj', true),
    project('Host.csproj', 2, 'Api.csproj'),
  ];

  it('places changed projects first and orders each column by the project that brought it in', () => {
    const layout = layoutProjectGraph(projects, [
      { from: 'Api.csproj', to: 'Core.csproj' },
      { from: 'Host.csproj', to: 'Api.csproj' },
      { from: 'Api.Tests.csproj', to: 'Api.csproj' },
      { from: 'Core.csproj', to: 'Zed.csproj' },
      { from: 'Api.csproj', to: 'Missing.csproj' },
    ]);
    const column = (index: number) => layout.nodes.filter((node) => node.column === index).map((node) => node.id);
    expect(column(0)).toEqual(['Core.csproj', 'Util.csproj']);
    expect(column(1)).toEqual(['Api.csproj', 'Api.Tests.csproj', 'Zed.csproj']);
    expect(column(2)).toEqual(['Host.csproj']);
    const { width, height, gapX, gapY, pad } = PROJECT_BOX;
    expect(layout.width).toBe(pad * 2 + 3 * (width + gapX) - gapX);
    expect(layout.height).toBe(pad * 2 + 3 * (height + gapY) - gapY);
    expect(layout.edges).toHaveLength(4);
    const leftward = layout.edges.find((edge) => edge.from === 'Api.csproj')!;
    expect(leftward.path.startsWith(`M ${pad + width + gapX} `)).toBe(true);
    const rightward = layout.edges.find((edge) => edge.from === 'Core.csproj')!;
    expect(rightward.path.startsWith(`M ${pad + width} `)).toBe(true);
    const sameColumn = layout.edges.find((edge) => edge.from === 'Api.Tests.csproj')!;
    expect(sameColumn.path).toContain(`C ${pad + width + gapX - gapX / 3}`);
  });

  it('sizes an empty graph to its padding', () => {
    expect(layoutProjectGraph([], [])).toEqual({ nodes: [], edges: [], width: PROJECT_BOX.pad * 2, height: PROJECT_BOX.pad * 2 });
  });

  it('traces the path from a change to a project', () => {
    expect(impactPath(projects, 'Host.csproj')).toEqual(['Core.csproj', 'Api.csproj', 'Host.csproj']);
    expect(impactPath(projects, 'Missing.csproj')).toEqual([]);
  });
});

describe('codeGraphWithoutTests', () => {
  const graph = {
    root: '/r', branch: null, base: null, totalProjects: 3, hiddenImpacted: 0, unmappedFiles: [], symbols: [],
    projects: [project('core', 0), project('api', 1, 'core'), project('core.tests', 1, 'core', true)],
    edges: [{ from: 'api', to: 'core' }, { from: 'core.tests', to: 'core' }],
  };

  it('drops test projects and their references', () => {
    const result = codeGraphWithoutTests(graph);
    expect(result.projects.map((item) => item.id)).toEqual(['core', 'api']);
    expect(result.edges).toEqual([{ from: 'api', to: 'core' }]);
  });

  it('returns the same graph when it has no test projects', () => {
    const plain = { ...graph, projects: graph.projects.slice(0, 2) };
    expect(codeGraphWithoutTests(plain)).toBe(plain);
  });
});
