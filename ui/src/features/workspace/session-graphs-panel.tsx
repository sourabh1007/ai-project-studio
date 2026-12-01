import { Button } from '../../components/ui.js';
import { GraphIcon, ProjectsIcon, RefreshIcon } from '../../components/icons.js';
import { Spinner } from '../../components/loading.js';
import { useFreshRows } from '../../hooks/use-fresh-rows.js';
import { CHANGE_KIND, countLabel, splitPath } from '../../lib/working-changes.js';
import type { ChangeGraphNode, ImpactProject } from '../../lib/types.js';
import { codeGraphWithoutTests } from '../../lib/project-graph-layout.js';
import { TestsToggle, useIncludeTests } from './tests-toggle.js';
import { useSessionChangeGraph, useSessionCodeGraph } from './use-working-changes.js';
import './changes.css';
import './session-graphs.css';

interface PaneProps {
  sessionId: string;
  active: boolean;
  /** Bumped whenever the session reports a file edit; refreshes at once. */
  liveSignal?: number;
  /** Opens the diagram beside the console, focused on a file or project (null: no focus). */
  onOpen: (focus: string | null) => void;
}

function PaneState({ loading, error, label, onRetry }: { loading: boolean; error: string | null; label: string; onRetry: () => void }) {
  if (loading) return <div className="changes-pane changes-pane-loading"><Spinner size={16} label={label} /></div>;
  return (
    <div className="changes-pane">
      <p role="alert" className="changes-error">{error}</p>
      <Button variant="ghost" onClick={onRetry}><RefreshIcon size={13} /> Retry</Button>
    </div>
  );
}

/**
 * Right-panel list of the Change graph's blocks (changed files by project).
 * Clicking one opens the diagram beside the console with that block explained.
 */
export function ChangeGraphPane({ sessionId, active, liveSignal = 0, onOpen }: PaneProps) {
  const graph = useSessionChangeGraph(sessionId, { active, signal: liveSignal });
  const [includeTests, setIncludeTests] = useIncludeTests();
  const allChanged = (graph.data?.nodes ?? []).filter((node) => node.kind === 'changed');
  const changed = includeTests ? allChanged : allChanged.filter((node) => node.category !== 'test');
  const fresh = useFreshRows(sessionId, changed.map((node) => [node.path, `${node.changeKind}:${node.diff.length}`] as const));
  if (!graph.data) return <PaneState loading={graph.loading} error={graph.error} label="Mapping the change" onRetry={graph.refresh} />;
  const projects = graph.data.projects.filter((project) => changed.some((node) => node.projectId === project.id));
  const byProject = (id: string) => changed.filter((node) => node.projectId === id);
  return (
    <div className="changes-pane graph-pane">
      <div className="changes-toolbar">
        <p className="graph-pane-summary">
          {countLabel(changed.length, 'changed file')} · {countLabel(projects.length, 'project')} · {countLabel(graph.data.edges.length, 'link')}
        </p>
        <TestsToggle include={includeTests} onChange={setIncludeTests} hidden={allChanged.length - changed.length} />
        <button type="button" className="changes-icon-btn" aria-label="Open the Change graph diagram" title="Open the diagram beside the console" onClick={() => onOpen(null)}><GraphIcon size={14} /></button>
        <button type="button" className="changes-icon-btn" aria-label="Refresh Change graph" title="Refresh" onClick={graph.refresh}><RefreshIcon size={13} /></button>
      </div>
      {graph.error && <p role="alert" className="changes-error">Showing the last result: {graph.error}</p>}
      <div className="changes-scroll">
        {changed.length === 0 && <p className="changes-empty">{allChanged.length > 0 ? 'Only test files changed. Turn on Tests to see them.' : 'No changes yet. Blocks appear as the session edits files.'}</p>}
        {projects.map((project) => (
          <section key={project.id} className="graph-pane-group" aria-label={project.name}>
            <h4 className="changes-section-title" title={project.path ?? undefined}><ProjectsIcon size={12} /> {project.name} <span>{byProject(project.id).length}</span></h4>
            <ul className="changes-list">
              {byProject(project.id).map((node: ChangeGraphNode) => {
                const kind = CHANGE_KIND[node.changeKind === 'renamed' ? 'modified' : node.changeKind ?? 'modified'];
                return (
                  <li key={node.path} className={`changes-row${fresh.has(node.path) ? ' is-fresh' : ''}`} data-kind={node.changeKind}>
                    <button type="button" className="changes-row-main" title={node.path} onClick={() => onOpen(node.path)}>
                      <span className="changes-kind" aria-hidden="true">{kind.letter}</span>
                      <span className="sr-only">{kind.label}: </span>
                      <span className="changes-name">{splitPath(node.path).name}</span>
                      {node.category === 'test' && <span className="graph-tag">test</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

const LEVELS: Array<{ title: string; match: (project: ImpactProject) => boolean }> = [
  { title: 'Changed projects', match: (project) => project.depth === 0 },
  { title: 'Use the changed code', match: (project) => project.depth > 0 },
];

/**
 * Right-panel list of the Code graph: changed projects and the projects whose
 * code uses the changed types (nothing about the rest of the repository). Clicking one opens the diagram beside the console with that
 * project's impact explained.
 */
export function CodeGraphPane({ sessionId, active, liveSignal = 0, onOpen }: PaneProps) {
  const graph = useSessionCodeGraph(sessionId, { active, signal: liveSignal });
  const [includeTests, setIncludeTests] = useIncludeTests();
  if (!graph.data) return <PaneState loading={graph.loading} error={graph.error} label="Finding affected projects" onRetry={graph.refresh} />;
  const data = includeTests ? graph.data : codeGraphWithoutTests(graph.data);
  const hiddenTests = graph.data.projects.length - data.projects.length;
  const { projects, totalProjects, hiddenImpacted, unmappedFiles, symbols } = data;
  const changed = projects.filter((project) => project.role === 'changed').length;
  return (
    <div className="changes-pane graph-pane">
      <div className="changes-toolbar">
        <p className="graph-pane-summary">
          {countLabel(changed, 'changed project')} · {projects.length - changed + hiddenImpacted} use the change
        </p>
        <TestsToggle include={includeTests} onChange={setIncludeTests} hidden={hiddenTests} />
        <button type="button" className="changes-icon-btn" aria-label="Open the Code graph diagram" title="Open the diagram beside the console" onClick={() => onOpen(null)}><ProjectsIcon size={14} /></button>
        <button type="button" className="changes-icon-btn" aria-label="Refresh Code graph" title="Refresh" onClick={graph.refresh}><RefreshIcon size={13} /></button>
      </div>
      {graph.error && <p role="alert" className="changes-error">Showing the last result: {graph.error}</p>}
      {symbols.length > 0 && (
        <p className="graph-pane-hint" title={symbols.join(', ')}>
          Changed code: {symbols.slice(0, 6).join(', ')}{symbols.length > 6 ? ` +${symbols.length - 6}` : ''}
        </p>
      )}
      <div className="changes-scroll">
        {totalProjects === 0 && <p className="changes-empty">No .NET projects (.csproj, .fsproj, .vbproj) were found in this repository.</p>}
        {totalProjects > 0 && projects.length === 0 && <p className="changes-empty">No project is affected yet. Projects appear as the session edits files.</p>}
        {changed > 0 && projects.length === changed && hiddenImpacted === 0 && (
          <p className="changes-empty">{symbols.length > 0 ? 'No other project uses the changed code.' : 'No public code changed, so no other project can use it.'}</p>
        )}
        {LEVELS.map((level) => {
          const items = projects.filter(level.match);
          if (items.length === 0) return null;
          return (
            <section key={level.title} className="graph-pane-group" aria-label={`${level.title} (${items.length})`}>
              <h4 className="changes-section-title">{level.title} <span>{items.length}</span></h4>
              <ul className="changes-list">
                {items.map((project) => (
                  <li key={project.id} className="changes-row" data-role={project.role}>
                    <button type="button" className="changes-row-main" title={project.id} onClick={() => onOpen(project.id)}>
                      <span className={`graph-dot is-${project.role}${project.depth > 1 ? ' is-far' : ''}`} aria-hidden="true" />
                      <span className="changes-name">{project.name}</span>
                      {project.test && <span className="graph-tag">test</span>}
                      <span className="changes-dir">
                        {project.role === 'changed' ? countLabel(project.changedFiles.length, 'changed file') : `uses ${project.uses.join(', ')} · ${countLabel(project.usageFiles, 'file')}`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        {hiddenImpacted > 0 && <p className="changes-empty">+{countLabel(hiddenImpacted, 'more project')} using the change not shown.</p>}
        {unmappedFiles.length > 0 && <p className="changes-empty">{countLabel(unmappedFiles.length, 'changed file')} outside any project (docs, pipelines, root files).</p>}
      </div>
    </div>
  );
}
