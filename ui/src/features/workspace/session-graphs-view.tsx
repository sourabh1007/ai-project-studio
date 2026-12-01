import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApi } from '../../app/api-context.js';
import { Button } from '../../components/ui.js';
import { RefreshIcon } from '../../components/icons.js';
import { Spinner } from '../../components/loading.js';
import { ChangeFileDetail, ChangeGraph } from '../pr-review-page/change-graph.js';
import { TestsToggle, useIncludeTests } from './tests-toggle.js';
import { nodeNeedsExplanation } from '../../lib/change-graph-helpers.js';
import { codeGraphWithoutTests, impactPath, layoutProjectGraph, PROJECT_BOX } from '../../lib/project-graph-layout.js';
import { countLabel, splitPath } from '../../lib/working-changes.js';
import type { ChangeGraphCategory, ChangeGraphStep, Session, SessionChangeExplanation, SessionImpactExplanation } from '../../lib/types.js';
import { errorText, useSessionChangeGraph, useSessionCodeGraph } from './use-working-changes.js';
import './changes.css';
import './session-graphs.css';

const bullets = (items: string[]) => items.map((item) => `- ${item}`).join('\n');

function GraphState({ loading, error, label, onRetry }: { loading: boolean; error: string | null; label: string; onRetry: () => void }) {
  if (loading) return <div className="graph-view graph-view-empty"><Spinner size={18} label={label} /></div>;
  return (
    <div className="graph-view graph-view-empty">
      <p role="alert" className="changes-error">{error}</p>
      <Button variant="ghost" onClick={onRetry}><RefreshIcon size={13} /> Retry</Button>
    </div>
  );
}

/**
 * The Change graph beside the console: the session's changed files grouped by
 * project with the links between them. Clicking a block (here or in the right
 * panel) loads that file in this tab, like the PR preview, with concise AI bullets.
 */
export function SessionChangeGraphView({ session, focusPath, liveSignal = 0, onFocus }: {
  session: Session;
  focusPath: string | null;
  liveSignal?: number;
  /** Shows a file's page (or the diagram again with null). */
  onFocus: (path: string | null) => void;
}) {
  const api = useApi();
  const graph = useSessionChangeGraph(session.id, { active: true, signal: liveSignal });
  const [explanations, setExplanations] = useState<Record<string, SessionChangeExplanation>>({});
  const [explaining, setExplaining] = useState<ReadonlySet<string>>(new Set());
  const [failure, setFailure] = useState<string | null>(null);
  const [category, setCategory] = useState<ChangeGraphCategory>('code');
  const [includeTests, setIncludeTests] = useIncludeTests();
  const shown: ChangeGraphCategory = includeTests ? category : 'code';

  const explain = useCallback((path: string) => {
    setFailure(null);
    setExplaining((current) => new Set(current).add(path));
    api.explainSessionChange(session.id, path).then(
      (explanation) => setExplanations((current) => ({ ...current, [path]: explanation })),
      (cause) => setFailure(`Could not explain ${splitPath(path).name}: ${errorText(cause)}`),
    ).finally(() => setExplaining((current) => {
      const next = new Set(current);
      next.delete(path);
      return next;
    }));
  }, [api, session.id]);

  const step = useMemo((): ChangeGraphStep | null => graph.data && {
    status: 'ready', metaSessionId: null, usage: null, failure: null, activity: [], generatedAt: null,
    projects: graph.data.projects,
    edges: graph.data.edges,
    nodes: graph.data.nodes.map((node) => {
      const explanation = explanations[node.path];
      return explanation ? { ...node, whatItDoes: bullets(explanation.whatItDoes), whatChanged: bullets(explanation.whatChanged) } : node;
    }),
  }, [graph.data, explanations]);

  // A block picked in the right panel opens in its own category and is explained.
  const focused = step?.nodes.find((node) => node.path === focusPath && node.kind === 'changed');
  useEffect(() => {
    if (!focused) return;
    setCategory(focused.category);
    if (nodeNeedsExplanation(focused) && !explaining.has(focused.path)) explain(focused.path);
    // Only a new focus (not each refresh) triggers this.
  }, [focused?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!step) return <GraphState loading={graph.loading} error={graph.error} label="Mapping the change" onRetry={graph.refresh} />;
  const page = focusPath ? step.nodes.find((node) => node.path === focusPath) : undefined;
  if (page) {
    return (
      <div className="graph-view graph-file-view">
        <div className="graph-view-bar">
          <button type="button" className="graph-back" onClick={() => onFocus(null)}>← Change graph</button>
          <button type="button" className="changes-icon-btn" aria-label="Refresh Change graph" title="Refresh" onClick={graph.refresh}><RefreshIcon size={13} /></button>
        </div>
        {failure && <p role="alert" className="changes-error">{failure}</p>}
        <div className="graph-file-scroll">
          <ChangeFileDetail step={step} node={page} category={page.category} explaining={explaining.has(page.path)}
            onClose={() => onFocus(null)} onNavigate={onFocus} />
        </div>
      </div>
    );
  }
  const count = (value: ChangeGraphCategory) => step.nodes.filter((node) => node.category === value && node.kind === 'changed').length;
  return (
    <div className="graph-view">
      <div className="graph-view-bar">
        <span className="changes-view-toggle graph-view-toggle" role="radiogroup" aria-label="Show">
          <button type="button" role="radio" aria-checked={shown === 'code'} onClick={() => setCategory('code')}>Code <span>{count('code')}</span></button>
          {includeTests && <button type="button" role="radio" aria-checked={shown === 'test'} onClick={() => setCategory('test')}>Tests <span>{count('test')}</span></button>}
        </span>
        <TestsToggle include={includeTests} onChange={setIncludeTests} hidden={count('test')} />
        <span className="graph-view-hint">Click a block to open its explanation and diff.</span>
        <button type="button" className="changes-icon-btn" aria-label="Refresh Change graph" title="Refresh" onClick={graph.refresh}><RefreshIcon size={13} /></button>
      </div>
      {graph.error && <p role="alert" className="changes-error">Showing the last result: {graph.error}</p>}
      {failure && <p role="alert" className="changes-error">{failure}</p>}
      <div className="graph-view-canvas">
        {count(shown) === 0
          ? <p className="changes-empty">No {shown === 'code' ? 'code' : 'test'} changes yet.</p>
          : <ChangeGraph step={step} category={shown} explaining={explaining} onExplainFile={explain} onSelectFile={onFocus} />}
      </div>
    </div>
  );
}

type ImpactState = { status: 'loading' } | { status: 'ready'; value: SessionImpactExplanation } | { status: 'error'; error: string };

/**
 * The Code graph beside the console: changed projects and every project that
 * depends on them, left to right by distance from the change. Clicking a
 * project highlights how the change reaches it and explains the impact in
 * concise AI bullets.
 */
export function SessionCodeGraphView({ session, focusId, liveSignal = 0, onSelect }: {
  session: Session;
  focusId: string | null;
  liveSignal?: number;
  onSelect: (id: string | null) => void;
}) {
  const api = useApi();
  const graph = useSessionCodeGraph(session.id, { active: true, signal: liveSignal });
  const [impacts, setImpacts] = useState<Record<string, ImpactState>>({});
  const [includeTests, setIncludeTests] = useIncludeTests();
  const raw = graph.data;
  const data = useMemo(() => (raw && !includeTests ? codeGraphWithoutTests(raw) : raw), [raw, includeTests]);
  const hiddenTests = (raw?.projects.length ?? 0) - (data?.projects.length ?? 0);
  const layout = useMemo(() => (data ? layoutProjectGraph(data.projects, data.edges) : null), [data]);
  const selected = data?.projects.find((project) => project.id === focusId) ?? null;

  const load = useCallback((id: string) => {
    setImpacts((current) => ({ ...current, [id]: { status: 'loading' } }));
    api.explainSessionImpact(session.id, id).then(
      (value) => setImpacts((current) => ({ ...current, [id]: { status: 'ready', value } })),
      (cause) => setImpacts((current) => ({ ...current, [id]: { status: 'error', error: errorText(cause) } })),
    );
  }, [api, session.id]);

  useEffect(() => {
    if (selected && !impacts[selected.id]) load(selected.id);
  }, [selected, impacts, load]);

  if (!data || !layout) return <GraphState loading={graph.loading} error={graph.error} label="Finding affected projects" onRetry={graph.refresh} />;
  const byId = new Map(data.projects.map((project) => [project.id, project]));
  const path = selected ? impactPath(data.projects, selected.id) : [];
  const onPath = (from: string, to: string) => path.indexOf(from) > 0 && path.indexOf(from) === path.indexOf(to) + 1;
  const changed = data.projects.filter((project) => project.role === 'changed').length;
  const impact = selected ? impacts[selected.id] : undefined;
  const { width, height } = PROJECT_BOX;
  return (
    <div className="graph-view">
      <div className="graph-view-bar">
        <span className="graph-legend">
          <span><span className="graph-dot is-changed" aria-hidden="true" /> Changed {changed}</span>
          <span><span className="graph-dot is-impacted" aria-hidden="true" /> Uses the change {data.projects.filter((project) => project.depth > 0).length}</span>
        </span>
        <span className="graph-view-hint">
          {data.hiddenImpacted > 0 ? `${data.hiddenImpacted} more using the change not shown. ` : ''}Arrows point to the project referenced.
        </span>
        <TestsToggle include={includeTests} onChange={setIncludeTests} hidden={hiddenTests} />
        <button type="button" className="changes-icon-btn" aria-label="Refresh Code graph" title="Refresh" onClick={graph.refresh}><RefreshIcon size={13} /></button>
      </div>
      {graph.error && <p role="alert" className="changes-error">Showing the last result: {graph.error}</p>}
      <div className="code-graph-body">
        <div className="graph-view-canvas code-graph-canvas">
          {data.projects.length === 0
            ? <p className="changes-empty">{data.totalProjects === 0 ? 'No .NET projects (.csproj, .fsproj, .vbproj) were found in this repository.' : 'No project is affected yet. Projects appear as the session edits files.'}</p>
            : (
              <svg width={layout.width} height={layout.height} role="img" aria-label="Projects affected by the change">
                <defs>
                  <marker id="code-graph-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                    <path d="M 0 0 L 10 5 L 0 10 z" className="code-graph-arrowhead" />
                  </marker>
                </defs>
                {layout.edges.map((edge) => (
                  <path key={`${edge.from}>${edge.to}`} d={edge.path} markerEnd="url(#code-graph-arrow)"
                    className={`code-graph-edge${onPath(edge.from, edge.to) ? ' is-path' : ''}`} />
                ))}
                {layout.nodes.map((node) => {
                  const project = byId.get(node.id)!;
                  const meta = project.role === 'changed'
                    ? countLabel(project.changedFiles.length, 'changed file')
                    : `uses ${project.uses.join(', ')}`;
                  return (
                    <g key={node.id} transform={`translate(${node.x} ${node.y})`} role="button" tabIndex={0}
                      aria-label={`${project.name}, ${project.role === 'changed' ? 'changed' : `affected, level ${project.depth}`}`}
                      aria-pressed={selected?.id === node.id}
                      className={`code-graph-node is-${project.role}${project.depth > 1 ? ' is-far' : ''}${selected?.id === node.id ? ' is-selected' : ''}${path.includes(node.id) ? ' is-path' : ''}`}
                      onClick={() => onSelect(node.id)}
                      onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(node.id); } }}>
                      <rect width={width} height={height} rx={8} />
                      <text x={12} y={24} className="code-graph-name">{project.name.length > 28 ? `${project.name.slice(0, 27)}…` : project.name}</text>
                      <text x={12} y={44} className="code-graph-meta">{project.test ? `test · ${meta}` : meta}</text>
                    </g>
                  );
                })}
              </svg>
            )}
        </div>
        {selected && (
          <aside className="code-graph-detail" aria-label={`${selected.name} impact`}>
            <header className="code-graph-detail-head">
              <span className={`graph-dot is-${selected.role}${selected.depth > 1 ? ' is-far' : ''}`} aria-hidden="true" />
              <h4>{selected.name}</h4>
              <button type="button" className="changes-icon-btn" aria-label="Close impact details" onClick={() => onSelect(null)}>×</button>
            </header>
            <ul className="code-graph-facts">
              {selected.role === 'changed'
                ? <li>{countLabel(selected.changedFiles.length, 'changed file')}: {selected.changedFiles.slice(0, 5).map((file) => splitPath(file).name).join(', ')}{selected.changedFiles.length > 5 ? ', …' : ''}</li>
                : <>
                  <li>Uses {selected.uses.join(', ')} in {countLabel(selected.usageFiles, 'file')}.</li>
                  <li>Reached through {path.map((id) => byId.get(id)!.name).join(' → ')}</li>
                </>}
              {selected.test && <li>Test project: run it to confirm the change.</li>}
            </ul>
            {(!impact || impact.status === 'loading') && <p className="graph-explaining"><Spinner size={13} label="Analyzing impact" /></p>}
            {impact?.status === 'error' && (
              <div>
                <p role="alert" className="changes-error">Could not explain the impact: {impact.error}</p>
                <Button variant="ghost" onClick={() => load(selected.id)}><RefreshIcon size={13} /> Retry</Button>
              </div>
            )}
            {impact?.status === 'ready' && (
              <>
                {([['Impact', impact.value.impact], ['Risks', impact.value.risks], ['What to check', impact.value.verify]] as const).map(([title, items]) => items.length > 0 && (
                  <section key={title} className="code-graph-section">
                    <h5>{title}</h5>
                    <ul className="cg-bullets">{items.map((item, index) => <li key={index}>{item}</li>)}</ul>
                  </section>
                ))}
              </>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
