import type { ImpactProject, SessionCodeGraph } from './types.js';

/** Size and spacing of Code graph project boxes, in SVG units. */
export const PROJECT_BOX = { width: 220, height: 62, gapX: 96, gapY: 16, pad: 24 } as const;

export interface PlacedProject {
  id: string;
  x: number;
  y: number;
  column: number;
}

export interface PlacedImpactEdge {
  from: string;
  to: string;
  /** SVG path from the dependent project to the project it references. */
  path: string;
}

export interface ProjectGraphLayout {
  nodes: PlacedProject[];
  edges: PlacedImpactEdge[];
  width: number;
  height: number;
}

/**
 * Lays the Code graph out left to right by distance from the change: changed
 * projects in the first column, their dependents in the next, and so on. Rows
 * follow the project that pulled each one in, so related projects line up and
 * edges cross less. Edges run from a dependent to the project it references.
 */
export function layoutProjectGraph(
  projects: readonly ImpactProject[],
  edges: ReadonlyArray<{ from: string; to: string }>,
): ProjectGraphLayout {
  const { width, height, gapX, gapY, pad } = PROJECT_BOX;
  const depths = [...new Set(projects.map((project) => project.depth))].sort((left, right) => left - right);
  const rows = new Map<string, number>();
  const nodes: PlacedProject[] = [];
  let maxRows = 0;
  depths.forEach((depth, column) => {
    const ordered = projects
      .filter((project) => project.depth === depth)
      .sort((left, right) => (rows.get(left.via ?? '') ?? -1) - (rows.get(right.via ?? '') ?? -1)
        || Number(left.test) - Number(right.test)
        || left.name.localeCompare(right.name));
    ordered.forEach((project, row) => {
      rows.set(project.id, row);
      nodes.push({ id: project.id, x: pad + column * (width + gapX), y: pad + row * (height + gapY), column });
    });
    maxRows = Math.max(maxRows, ordered.length);
  });
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const placedEdges: PlacedImpactEdge[] = [];
  for (const edge of edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to) continue;
    const fy = from.y + height / 2;
    const ty = to.y + height / 2;
    if (from.column === to.column) {
      // Same column: loop out to the left between the two boxes.
      const left = from.x - gapX / 3;
      placedEdges.push({ from: edge.from, to: edge.to, path: `M ${from.x} ${fy} C ${left} ${fy}, ${left} ${ty}, ${to.x} ${ty}` });
      continue;
    }
    const start = from.column > to.column ? from.x : from.x + width;
    const end = from.column > to.column ? to.x + width : to.x;
    const middle = (start + end) / 2;
    placedEdges.push({ from: edge.from, to: edge.to, path: `M ${start} ${fy} C ${middle} ${fy}, ${middle} ${ty}, ${end} ${ty}` });
  }
  return {
    nodes,
    edges: placedEdges,
    width: depths.length === 0 ? pad * 2 : pad * 2 + depths.length * (width + gapX) - gapX,
    height: maxRows === 0 ? pad * 2 : pad * 2 + maxRows * (height + gapY) - gapY,
  };
}

/** Ids of the projects on the path from a changed project to `id` (inclusive). */
export function impactPath(projects: readonly ImpactProject[], id: string): string[] {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const path: string[] = [];
  let current = byId.get(id);
  while (current) {
    path.unshift(current.id);
    current = current.via ? byId.get(current.via) : undefined;
  }
  return path;
}

/** The code graph without test projects and the references touching them. */
export function codeGraphWithoutTests(graph: SessionCodeGraph): SessionCodeGraph {
  const projects = graph.projects.filter((project) => !project.test);
  if (projects.length === graph.projects.length) return graph;
  const kept = new Set(projects.map((project) => project.id));
  return { ...graph, projects, edges: graph.edges.filter((edge) => kept.has(edge.from) && kept.has(edge.to)) };
}
