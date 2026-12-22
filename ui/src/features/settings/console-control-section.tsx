import { useEffect, useState } from 'react';
import { useApi } from '../../app/api-context.js';
import type { IdeCapability, IdeCapabilityList } from '../../lib/ide-commands.js';
import './console-control-section.css';

const CATEGORY_LABELS: Record<string, string> = {
  context: 'Context', navigation: 'Navigation', files: 'Files and links', sessions: 'Sessions',
  reviews: 'Reviews', planner: 'Task Tracker', appearance: 'Appearance', metasessions: 'Metasessions',
};

function Switch({ checked, label, disabled, onChange }: {
  checked: boolean; label: string; disabled?: boolean; onChange: (checked: boolean) => void;
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
      className="console-switch" onClick={() => onChange(!checked)}>
      <span className="console-switch-track" aria-hidden="true"><span className="console-switch-thumb" /></span>
    </button>
  );
}

/**
 * Settings › Console control: what CLI sessions may do in the IDE. Every
 * capability has its own on/off switch and an "ask me first" switch; the master
 * switch turns console control off entirely. Changes apply immediately.
 */
export function ConsoleControlSection() {
  const api = useApi();
  const [list, setList] = useState<IdeCapabilityList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.getIdeCapabilities().then(
      (next) => { if (!cancelled) setList(next); },
      (cause: unknown) => { if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause)); },
    );
    return () => { cancelled = true; };
  }, [api]);

  const save = (patch: Parameters<typeof api.updateIdeCapabilities>[0]) => {
    setSaving(true);
    setError(null);
    api.updateIdeCapabilities(patch).then(
      (next) => setList(next),
      (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)),
    ).finally(() => setSaving(false));
  };

  if (!list) return error ? <p role="alert" className="console-control-error">{error}</p> : <p className="console-control-note">Loading…</p>;
  const groups = new Map<string, IdeCapability[]>();
  for (const capability of list.capabilities) {
    groups.set(capability.category, [...(groups.get(capability.category) ?? []), capability]);
  }
  return (
    <div className="console-control">
      <div className="console-control-master">
        <div>
          <strong>Let consoles control the IDE</strong>
          <p className="console-control-note">
            AI sessions use the <code>ide_*</code> tools of the AI Project Studio MCP server to open files and previews,
            switch pages, start reviews and more. New consoles pick up the tools; the switches below apply at once.
          </p>
        </div>
        <Switch checked={list.enabled} label="Let consoles control the IDE" disabled={saving}
          onChange={(enabled) => save({ enabled })} />
      </div>
      {error && <p role="alert" className="console-control-error">{error}</p>}
      <table className="console-control-table" aria-disabled={!list.enabled}>
        <thead>
          <tr><th>Capability</th><th>Allowed</th><th>Ask me first</th></tr>
        </thead>
        {[...groups].map(([category, capabilities]) => (
          <tbody key={category}>
            <tr className="console-control-group"><th colSpan={3}>{CATEGORY_LABELS[category] ?? category}</th></tr>
            {capabilities.map((capability) => (
              <tr key={capability.id}>
                <td>
                  <span className="console-control-title">{capability.title}</span>
                  <span className="console-control-note">{capability.description}</span>
                  <code className="console-control-id">ide_{capability.id}</code>
                </td>
                <td><Switch checked={capability.enabled} label={`Allow ${capability.title}`} disabled={saving || !list.enabled}
                  onChange={(on) => save({ commands: { [capability.id]: on } })} /></td>
                <td>{capability.backend ? <span className="console-control-note">—</span> : (
                  <Switch checked={capability.requiresApproval} label={`Ask before ${capability.title}`}
                    disabled={saving || !list.enabled || !capability.enabled}
                    onChange={(on) => save({ approvals: { [capability.id]: on } })} />
                )}</td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}
