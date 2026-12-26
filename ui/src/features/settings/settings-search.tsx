import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AiIcon, ChevronRightIcon, CloseIcon, ConfigIcon, SearchIcon, SettingsIcon } from '../../components/icons.js';
import { useApi } from '../../app/api-context.js';
import { useAutomationReadiness } from '../../app/automation-readiness.js';
import { Button, ErrorText } from '../../components/ui.js';
import { Spinner } from '../../components/loading.js';
import { fieldLabel } from '../../lib/settings-model.js';
import type { FieldMeta } from '../../lib/types.js';

export const SETTINGS_DESTINATIONS = [
  { id: 'ui:tools', label: 'Active CLI & tools', tab: 'cli', description: 'Select, install or sign in to Copilot, Agency or Claude; native tool commands.' },
  { id: 'ui:prompts', label: 'Prompts & commands', tab: 'prompts', description: 'Customize AI instructions, prompts, templates and slash commands.' },
  { id: 'ui:metasessions', label: 'Metasession capacity', tab: 'metasession', description: 'Warm AI workers, parallel background sessions, model selection, credentials and recovery. More capacity uses more memory.' },
  { id: 'ui:console', label: 'Console permissions', tab: 'console', description: 'Control what AI consoles can do in the IDE, approval hooks and automatic answers to startup questions.' },
  { id: 'ui:teams', label: 'Saved teams', tab: 'context', description: 'Create, rename and edit teams and members for filtering pull requests by author.' },
  { id: 'ui:context', label: 'Workspace knowledge', tab: 'context', description: 'Edit global shared context and workspace conventions provided to sessions.' },
  { id: 'ui:appearance', label: 'Theme, fonts & motion', tab: 'appearance', description: 'Dark or light theme, colors, font size, readability, density, terminal appearance, animation and reduced motion.' },
  { id: 'ui:notifications', label: 'Notifications', tab: 'notifications', description: 'Desktop notifications, in-app toasts per category, quiet hours, taskbar badge and flashing, test notification.' },
  { id: 'ui:network', label: 'Network & credentials', tab: 'network', description: 'Inspect outbound connections, integration authentication and delegated credential storage.' },
  { id: 'ui:jobs', label: 'Background jobs', tab: 'background', description: 'Live job status, failures, pause or resume supported maintenance, usage collection and tracker jobs.' },
  { id: 'ui:system', label: 'Health, updates & diagnostics', tab: 'health', description: 'App version, software updates, logs, crashes, cleanup of attachments and review worktrees.' },
] as const;

interface Entry { id: string; label: string; description: string; reason?: string }

const SEARCH_EXAMPLES = ['use less memory', 'change font size', 'dark theme', 'switch CLI', 'manage teams', 'clean up logs'];

export function SettingsSearch({ schema, onOpen }: {
  schema: Record<string, FieldMeta>;
  onOpen: (id: string) => void;
}) {
  const api = useApi();
  const automation = useAutomationReadiness();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Entry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [limited, setLimited] = useState(false);
  const generation = useRef(0);
  const inputId = useId().replace(/:/g, '');
  useEffect(() => () => { generation.current += 1; }, []);
  // Search always covers every setting: UI sections plus all module fields.
  const catalog = useMemo<Entry[]>(() => [
    ...SETTINGS_DESTINATIONS,
    ...Object.entries(schema).flatMap(([namespace, meta]) =>
      Object.entries(meta.fields ?? {}).map(([key, field]) => ({
        id: `${namespace}.${key}`, label: `${fieldLabel(namespace)} / ${fieldLabel(key)}`,
        description: field.description ?? Object.keys(field.fields ?? {}).join(', '),
      }))),
  ], [schema]);
  const terms = query.toLowerCase().trim().split(/\s+/);
  const direct = query.trim().length < 2 ? [] : catalog.filter((entry) =>
    terms.every((term) => `${entry.id} ${entry.label} ${entry.description}`.toLowerCase().includes(term))).slice(0, 8);
  const shown = results ?? direct;
  const search = async (text = query) => {
    if (busy || text.trim().length < 2) return;
    const request = ++generation.current;
    setBusy(true);
    setError(null);
    setResults(null);
    setLimited(false);
    try {
      const response = await api.searchSettings({
        query: text.trim(),
        ui: SETTINGS_DESTINATIONS.map(({ id, label, description }) => ({ id, label, description })),
      });
      if (request === generation.current) {
        const allowed = new Set(catalog.map((entry) => entry.id));
        setResults(response.suggestions.filter((entry) => allowed.has(entry.id)));
        setLimited(response.limited);
      }
    } catch {
      if (request === generation.current) setError('AI search is unavailable. Use the direct matches below or browse the categories.');
    } finally {
      if (request === generation.current) setBusy(false);
    }
  };
  const reset = (next: string) => {
    generation.current += 1;
    setQuery(next);
    setResults(null);
    setError(null);
    setBusy(false);
  };
  const aiUnavailable = automation?.canAttempt === false;
  return <section className="settings-discovery" aria-label="Find settings">
    <form className={`settings-discovery-bar${busy ? ' is-busy' : ''}`}
      onSubmit={(event) => { event.preventDefault(); void search(); }}>
      <SearchIcon size={16} className="settings-discovery-icon" />
      <label className="sr-only" htmlFor={`${inputId}-query`}>Find a setting</label>
      <input id={`${inputId}-query`} className="settings-discovery-input" type="search" value={query} maxLength={500}
        aria-describedby={`${inputId}-hint`} autoComplete="off" spellCheck={false} autoFocus
        placeholder="Search settings, or describe what you want…"
        onKeyDown={(event) => { if (event.key === 'Escape' && query) { event.preventDefault(); reset(''); } }}
        onChange={(event) => reset(event.target.value)} />
      {query && <button type="button" className="settings-discovery-clear" aria-label="Clear search"
        onClick={() => reset('')}><CloseIcon size={14} /></button>}
      <Button type="submit" className="settings-discovery-ai" disabled={busy || query.trim().length < 2 || aiUnavailable}
        title={aiUnavailable ? 'AI search needs a ready CLI' : 'Rank related settings with AI. Never changes values.'}>
        {busy ? <><Spinner size={13} label="Searching settings" showLabel={false} /> Searching</> : <><AiIcon size={14} /> Search with AI</>}
      </Button>
    </form>
    <div className="settings-discovery-meta">
      <p id={`${inputId}-hint`} className="settings-discovery-hint">
        {aiUnavailable ? 'AI search needs a ready CLI. Name matches still appear as you type.'
          : <>Matches appear as you type · Press <kbd>Enter</kbd> to ask AI · <kbd>Esc</kbd> clears. AI never sees your values.</>}
      </p>
    </div>
    <ErrorText error={error} />
    {query.trim().length < 2 && <div className="settings-search-examples" aria-label="Example searches" role="group">
      <span className="settings-search-examples-label">Try</span>
      {SEARCH_EXAMPLES.map((example) => <button key={example} type="button" className="settings-search-example"
        onClick={() => { reset(example); if (!aiUnavailable) void search(example); }}>{example}</button>)}
    </div>}
    {query.trim().length >= 2 && <div className="settings-search-results" aria-live="polite">
      <div className="settings-search-results-head">
        {results ? <AiIcon size={13} /> : <SearchIcon size={13} />}
        <strong>{results ? 'AI suggestions' : 'Direct matches'}</strong>
        {shown.length > 0 && <span className="settings-search-count">{shown.length}</span>}
      </div>
      {busy && <div className="settings-search-skeleton" aria-hidden><span /><span /><span /></div>}
      {shown.map((entry, index) => {
        const isSection = entry.id.startsWith('ui:');
        return <button key={entry.id} type="button" className="settings-search-result"
          style={{ animationDelay: `${Math.min(index, 7) * 30}ms` }} onClick={() => onOpen(entry.id)}>
          <span className={`settings-search-result-icon${isSection ? ' is-section' : ''}`} aria-hidden>
            {isSection ? <SettingsIcon size={14} /> : <ConfigIcon size={14} />}
          </span>
          <span className="settings-search-result-text">
            <strong>{entry.label}</strong><span>{entry.reason ?? entry.description}</span>
          </span>
          <ChevronRightIcon size={14} className="settings-search-result-go" />
        </button>;
      })}
      {!shown.length && !busy && <p className="settings-search-empty">{results ? 'No matching settings found. Try different wording or browse manually.' : 'No direct matches. Search with AI to find related settings.'}</p>}
      {limited && <p className="field-hint">Some advanced metadata was omitted from the AI catalog. Browse Advanced for the complete configuration.</p>}
    </div>}
  </section>;
}
