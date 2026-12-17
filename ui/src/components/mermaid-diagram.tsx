import { useEffect, useId, useState } from 'react';

type MermaidApi = typeof import('mermaid').default;

let loading: Promise<MermaidApi> | null = null;
let renderSeq = 0;

/** Mermaid is large, so it loads on first use into its own chunk. */
function loadMermaid(): Promise<MermaidApi> {
  loading ??= import('mermaid').then((module) => module.default).catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}

/**
 * Renders a Mermaid diagram as SVG. Strict security mode disables click
 * handlers and HTML labels in model-written diagrams; invalid syntax falls
 * back to showing the diagram source instead of breaking the plan.
 */
export function MermaidDiagram({ code, label = 'Diagram' }: { code: string; label?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    setFailed(false);
    setSvg(null);
    const dark = document.documentElement.getAttribute('data-theme') !== 'light';
    loadMermaid()
      .then((mermaid) => {
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'default' });
        return mermaid.render(`mermaid-${id}-${(renderSeq += 1)}`, code);
      })
      .then((result) => { if (alive) setSvg(result.svg); })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [code, id]);
  if (failed) {
    return <pre className="plan-mermaid-fallback" aria-label={`${label} (source)`}><code>{code}</code></pre>;
  }
  if (svg === null) {
    return <div className="plan-mermaid is-loading" aria-busy="true">Rendering diagram…</div>;
  }
  return <div className="plan-mermaid" role="img" aria-label={label} dangerouslySetInnerHTML={{ __html: svg }} />;
}
