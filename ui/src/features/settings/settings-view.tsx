import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { useApi } from '../../app/api-context.js';
import { useAsync } from '../../hooks/use-async.js';
import { usePersistentState } from '../../hooks/use-persistent-state.js';
import type {
  ConfigUpdateResult,
  ConfigValue,
  FieldMeta,
} from '../../lib/types.js';
import {
  buildConfigTabs,
  buildFields,
  fieldGuidance,
  fieldLabel,
  matchesQuery,
  parseInput,
  sameValue,
  seedValue,
  type SettingField,
} from '../../lib/settings-model.js';
import { Button, Card, EmptyState, ErrorText, IconBadge, ConfirmDialog, Modal } from '../../components/ui.js';
import { SettingsPage, CollapsibleCard } from './settings-page.js';
import {
  ActivityIcon,
  AdministratorIcon,
  AiIcon,
  AuthKeyIcon,
  InfoIcon,
  IntelligenceIcon,
  OverviewIcon,
  PaletteIcon,
  SessionIcon,
  WorkspaceContextIcon,
  WriteIcon,
  LogsIcon,
  ConfigIcon,
  AdvancedIcon,
  BellIcon,
  ChevronIcon,
  SearchIcon,
} from '../../components/icons.js';
import { ErrorState } from '../../components/error-state.js';
import { Loader, LoadingStatus, Spinner } from '../../components/loading.js';
import { SelfHealButton } from '../../components/self-heal-button.js';
import { SharedContextPanel } from '../shared-context/shared-context-panel.js';
import { AutomationReadinessNotice, useAutomationReadiness } from '../../app/automation-readiness.js';
import { SoftwareUpdateSection } from '../updates/software-update-section.js';
import { CliSection } from './cli-section.js';
import { AppearanceSection } from './appearance-section.js';
import { NotificationSettings } from '../notifications/notification-settings.js';
import { useViewSection } from '../../hooks/use-view-section.js';
import { NetworkActivitySection } from './network-activity-section.js';
import { DiagnosticsSection } from './diagnostics-section.js';
import { HealthSection } from './health-section.js';
import { BackgroundJobsSection } from './background-jobs-section.js';
import { TeamsSection } from './teams-section.js';
import { SettingsSearch, SETTINGS_DESTINATIONS } from './settings-search.js';
import { RetainedImagesSection } from './retained-images-section.js';
import { RetainedTextSection } from './retained-text-section.js';
import { WorktreesSection } from './worktrees-section.js';
import { MetasessionPoolsSection } from './metasession-pools-section.js';
import { ConsoleControlSection } from './console-control-section.js';
import { StartupAnswersSection } from './startup-answers-section.js';
import { MetaOperationsSection } from '../meta-operations/meta-operations-section.js';
import { PromptsCommandsSection } from './prompts-commands-section.js';
import {
  OPEN_PROMPT_SETTINGS_EVENT,
  takePromptSettingsAnchor,
  type OpenPromptSettingsDetail,
} from './prompts-nav.js';
import {
  applyConfigUpdateToDraftStore,
  createNamespaceDraftState,
  discardNamespaceDraftConflicts,
  isSettingsDraftStore,
  reconcileSettingsDraftStore,
  updateNamespaceDraftValue,
  type NamespaceDraftState,
} from './settings-drafts.js';
import { desktopBridge } from '../../lib/desktop-bridge.js';
import { ToolsSection } from './tools-section.js';
import { toolFields, projectToolConfig, projectToolValues, setToolPatch } from './tools-model.js';

/** A namespace's saved draft, or a clean draft seeded from its current values. */
function namespaceDraftState(
  store: Record<string, NamespaceDraftState>,
  namespace: string,
  values: Record<string, ConfigValue>,
  fieldsMeta: Record<string, FieldMeta> | undefined,
): NamespaceDraftState {
  return store[namespace] ?? createNamespaceDraftState(buildFields(values, fieldsMeta));
}

function fieldPathLabel(path: string): string {
  return path
    .split('.')
    .filter(Boolean)
    .map((segment) => fieldLabel(segment))
    .join(' ');
}

function sanitizeIdPart(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'field';
}

function describeByIds(
  ...ids: Array<string | null | undefined>
): string | undefined {
  const value = ids.filter(Boolean).join(' ');
  return value || undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Renders the editor control for one setting inside a namespace. */
function FieldControl({
  field,
  draft,
  disabled,
  id,
  labelledBy,
  describedBy,
  invalid,
  onChange,
}: {
  field: SettingField;
  draft: string | boolean;
  disabled: boolean;
  id: string;
  labelledBy: string;
  describedBy?: string;
  invalid?: boolean;
  onChange: (next: string | boolean) => void;
}) {
  if (field.control === 'boolean') {
    return (
      <input
        id={id}
        type="checkbox"
        checked={draft as boolean}
        disabled={disabled}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.checked)}
      />
    );
  }
  if (field.control === 'enum') {
    const options = field.meta?.options ?? [];
    return (
      <select
        id={id}
        className="input"
        value={draft as string}
        disabled={disabled}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    );
  }
  if (field.control === 'json' || field.control === 'multiline') {
    return (
      <textarea
        id={id}
        className={field.control === 'json' ? 'input config-json' : 'input'}
        rows={field.control === 'json' ? 5 : 4}
        value={draft as string}
        disabled={disabled}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  return (
    <input
      id={id}
      className="input"
      type={field.control === 'number' ? 'number' : 'text'}
      value={draft as string}
      min={field.meta?.min}
      max={field.meta?.max}
      step={field.control === 'number' && field.meta?.int ? 1 : undefined}
      disabled={disabled}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-invalid={invalid || undefined}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

function ConfigFieldRow({
  namespace,
  field,
  draft,
  disabled,
  asking,
  overridden,
  validationError,
  onChange,
  onExplain,
  compactHelp = false,
}: {
  namespace: string;
  field: SettingField;
  draft: string | boolean;
  disabled: boolean;
  asking: boolean;
  overridden: boolean;
  validationError: string | null;
  onChange: (next: string | boolean) => void;
  onExplain: () => void;
  compactHelp?: boolean;
}) {
  const [helpOpen, setHelpOpen] = useState(false);
  const instanceId = useId().replace(/:/g, '');
  const fieldBaseId = `${instanceId}-${sanitizeIdPart(namespace)}-${sanitizeIdPart(field.key)}`;
  const labelId = `${fieldBaseId}-label`;
  const descriptionId = `${fieldBaseId}-description`;
  const errorId = `${fieldBaseId}-error`;
  const controlId = `${fieldBaseId}-control`;
  const label = fieldPathLabel(field.key);
  const guidance = fieldGuidance(namespace, field);
  const help = <dl className="settings-guidance">
    <dt>Impact</dt><dd>{guidance.impact}</dd>
    <dt>Safety</dt><dd>{guidance.safety}</dd>
    <dt>When it applies</dt><dd>{guidance.apply}</dd>
  </dl>;

  return (
    <div className="config-field-row">
      <div className="config-field-label">
        <label className="config-field-name" htmlFor={controlId} id={labelId}>
          {label}
        </label>
        {!compactHelp && <code className="config-field-key">{field.key}</code>}
        {!compactHelp && <span className="config-field-desc" id={descriptionId}>
          {guidance.purpose}
        </span>}
        {!compactHelp && <details className="settings-field-help"><summary>Impact &amp; safety</summary>{help}</details>}
        {compactHelp ? <button type="button" className="cli-info-button" aria-label={`About ${label}`}
          aria-haspopup="dialog" onClick={() => setHelpOpen(true)}><InfoIcon size={14} /></button> : <button
          type="button"
          className="config-field-explain"
          disabled={asking}
          onClick={onExplain}
        >
          Explain
        </button>}
        {overridden && (
          <span className="config-field-badge">overridden</span>
        )}
      </div>
      <div className="config-field-control">
        <FieldControl
          id={controlId}
          labelledBy={labelId}
          describedBy={describeByIds(
            compactHelp ? null : descriptionId,
            validationError ? errorId : null,
          )}
          invalid={!!validationError}
          field={field}
          draft={draft}
          disabled={disabled}
          onChange={onChange}
        />
        {validationError && (
          <p className="error-text" id={errorId}>
            {validationError}
          </p>
        )}
      </div>
      {helpOpen && <Modal title={`${label} setting`} onClose={() => setHelpOpen(false)} size="sm" className="cli-settings-help">
        <p>{guidance.purpose}</p>
        {help}
        <code>{namespace}.{field.key}</code>
        <div className="cli-provider-actions"><Button variant="secondary" disabled={asking} onClick={() => {
          setHelpOpen(false);
          onExplain();
        }}>Ask AI about this setting</Button></div>
      </Modal>}
    </div>
  );
}

/** Editable form for one config namespace, persisting overrides on save. */
function NamespaceEditor({
  namespace,
  values,
  fieldsMeta,
  overrideKeys,
  overridden,
  query,
  draftState,
  onDraftChange,
  onDiscardConflicts,
  onSaved,
  embedded = false,
}: {
  namespace: string;
  values: Record<string, ConfigValue>;
  fieldsMeta: Record<string, FieldMeta> | undefined;
  overrideKeys: Set<string>;
  overridden: boolean;
  query: string;
  draftState: NamespaceDraftState;
  onDraftChange: (key: string, next: string | boolean) => void;
  onDiscardConflicts: (keys?: readonly string[]) => void;
  onSaved: (result: ConfigUpdateResult) => void;
  embedded?: boolean;
}) {
  const api = useApi();
  const fields = useMemo<SettingField[]>(
    () => buildFields(values, fieldsMeta),
    [values, fieldsMeta],
  );
  const automation = useAutomationReadiness();
  const [busy, setBusy] = useState<null | 'save' | 'reset'>(null);
  const [error, setError] = useState<string | null>(null);
  const [assistOpen, setAssistOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [assistError, setAssistError] = useState<string | null>(null);
  const [open, setOpen] = usePersistentState<boolean>(
    `cw-settings-open:config:${namespace}`,
    false,
  );
  const draftValue = (field: SettingField) =>
    draftState.values[field.key] ?? seedValue(field.value, field.control);
  const validationErrors = useMemo(() => {
    const errors: Record<string, string> = {};
    for (const field of fields) {
      const draft = draftValue(field);
      if (sameValue(draft, field.value, field.control, field.meta)) {
        continue;
      }
      try {
        parseInput(draft, field.control, field.meta);
      } catch (err) {
        errors[field.key] = errorMessage(err);
      }
    }
    return errors;
  }, [fields, draftState.values]);

  async function askAssistant(q: string, key?: string) {
    const trimmed = q.trim();
    if (trimmed.length === 0 || asking || automation?.canAttempt === false) {
      return;
    }
    setAssistOpen(true);
    setQuestion(q);
    setAsking(true);
    setAnswer(null);
    setAssistError(null);
    try {
      const res = await api.askSettingsAssistant({ namespace, key, question: trimmed });
      setAnswer(res.answer);
    } catch {
      setAssistError(
        'The assistant is unavailable right now. Make sure a model is configured and try again.',
      );
    } finally {
      setAsking(false);
    }
  }

  const changed = fields.filter(
    (f) => !sameValue(draftValue(f), f.value, f.control, f.meta),
  );
  const dirty = changed.length > 0;
  const visible = fields.filter((f) => matchesQuery(namespace, f.key, query));
  const firstValidationError = changed
    .map((field) => validationErrors[field.key])
    .find(Boolean);

  function handleDraftChange(key: string, next: string | boolean) {
    setError(null);
    onDraftChange(key, next);
  }

  async function save() {
    setError(null);
    if (firstValidationError) {
      setError('Fix the highlighted setting values before saving.');
      return;
    }
    const patch: Record<string, unknown> = {};
    try {
      for (const f of changed) {
        setToolPatch(patch, f.key, parseInput(draftValue(f), f.control, f.meta));
      }
    } catch (err) {
      setError(errorMessage(err));
      return;
    }
    setBusy('save');
    try {
      onSaved(await api.updateConfig(namespace, patch));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function reset() {
    setBusy('reset');
    setError(null);
    try {
      onSaved(await api.resetConfig(namespace));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  if (visible.length === 0) {
    return null;
  }

  const expanded = embedded || query !== '' || open;

  return (
    <div className="config-module-card">
      <div className="config-module-head">
        {embedded ? <span className="config-module-title">Configuration</span> : <button
          type="button"
          className="config-module-toggle"
          aria-expanded={expanded}
          onClick={() => setOpen(!open)}
        >
          <ChevronIcon size={13} open={expanded} />
          <span className="config-module-title">
            <span>{fieldLabel(namespace)}</span>
            {overridden && <span className="config-badge">overridden</span>}
          </span>
        </button>}
        <div className="config-editor-actions">
          {automation?.canAttempt !== false && <Button
            variant="ghost"
            onClick={() => setAssistOpen((open) => !open)}
            aria-expanded={assistOpen}
          >
            ✨ Ask AI
          </Button>}
          <Button onClick={save} disabled={!dirty || busy !== null}>
            {busy === 'save' ? (
              <>
                <Spinner size={13} label="Saving" /> Saving…
              </>
            ) : (
              'Save'
            )}
          </Button>
          <Button
            variant="ghost"
            onClick={reset}
            disabled={!overridden || busy !== null}
          >
            {busy === 'reset' ? (
              <>
                <Spinner size={13} label="Resetting" /> Resetting…
              </>
            ) : (
              'Reset'
            )}
          </Button>
        </div>
      </div>
      {expanded && (
        <>
          {namespace === 'processAdmission' && <p role="note">Process admission limits apply after restarting the app, not to the current process budget.</p>}
          {namespace === 'selfRecovery' && <p role="note">Enabling self-recovery does not authorize automatic resume or prompt replay. Recovery requires authoritative provider confirmation that replay is safe; current providers do not supply that confirmation.</p>}
          {assistOpen && automation?.canAttempt !== false && (
        <div className="config-assistant">
          <AutomationReadinessNotice />
          <form
            className="config-assistant-ask"
            onSubmit={(e) => {
              e.preventDefault();
              void askAssistant(question);
            }}
          >
            <input
              className="config-assistant-input"
              value={question}
              placeholder={`Ask about the ${fieldLabel(namespace)} settings…`}
              onChange={(e) => setQuestion(e.target.value)}
              disabled={asking}
            />
            <Button type="submit" disabled={asking || question.trim().length === 0}>
              {asking ? (
                <>
                  <Spinner size={13} label="Thinking" /> Thinking…
                </>
              ) : (
                'Ask'
              )}
            </Button>
          </form>
          {asking && !answer && (
            <div className="config-assistant-answer config-assistant-pending">
              <Spinner size={13} label="Thinking" /> Consulting the model…
            </div>
          )}
          {answer && <div className="config-assistant-answer">{answer}</div>}
          <ErrorText error={assistError} />
          {assistError && (
            <SelfHealButton
              target="assistant-model"
              label="Configure a model"
              onHealed={() => {
                setAssistError(null);
                if (question) {
                  void askAssistant(question);
                }
              }}
            />
          )}
        </div>
      )}
      <div className="config-fields">
        {visible.map((f) => (
          <ConfigFieldRow
            key={f.key}
            namespace={namespace}
            field={f}
            draft={draftValue(f)}
            disabled={busy !== null}
            asking={asking || automation?.canAttempt === false}
            overridden={overrideKeys.has(f.key)}
            validationError={validationErrors[f.key] ?? null}
            compactHelp={embedded}
            onExplain={() =>
              void askAssistant(
                `Explain the "${fieldPathLabel(f.key)}" setting and recommend a good value.`,
                f.key,
              )
            }
            onChange={(next) => handleDraftChange(f.key, next)}
          />
        ))}
      </div>
        </>
      )}
      {draftState.conflicts.length > 0 && (
        <div className="config-dirty" role="alert">
          <span>
            Server updates conflict with your unsaved{' '}
            {draftState.conflicts.length === 1 ? 'change' : 'changes'} in{' '}
            {draftState.conflicts.map((key) => fieldPathLabel(key)).join(', ')}.
          </span>{' '}
          <Button
            variant="ghost"
            onClick={() => onDiscardConflicts()}
            disabled={busy !== null}
          >
            Discard conflicting changes
          </Button>
        </div>
      )}
      <ErrorText error={error} />
      {dirty && <span className="config-dirty">Unsaved changes</span>}
    </div>
  );
}

type TabId =
  | 'search'
  | 'appearance'
  | 'notifications'
  | 'cli'
  | 'config'
  | 'prompts'
  | 'metasession'
  | 'console'
  | 'network'
  | 'context'
  | 'background'
  | 'health';

interface TabDef {
  id: TabId;
  label: string;
}

// Search first (the default), then editable settings, Appearance and informational pages.
const TABS: TabDef[] = [
  { id: 'search', label: 'Search' },
  { id: 'cli', label: 'Tools & CLIs' },
  { id: 'prompts', label: 'Prompts & Commands' },
  { id: 'metasession', label: 'Metasession' },
  { id: 'console', label: 'Console control' },
  { id: 'context', label: 'Workspace context' },
  { id: 'config', label: 'Configuration' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'network', label: 'Network' },
  { id: 'background', label: 'Background jobs' },
  { id: 'health', label: 'System' },
];

const CATEGORIES: Array<{ id: string; label: string; description: string; tabs: TabId[]; icon: ComponentType<{ size?: number }> }> = [
  { id: 'search', label: 'Search', icon: SearchIcon, description: 'Type a setting name, or describe what you want and let AI find it. Nothing changes until you save.', tabs: ['search'] },
  { id: 'ai', label: 'AI & tools', icon: AiIcon, description: 'Choose your CLI, customize AI behavior and control session capabilities.', tabs: ['cli', 'prompts', 'metasession', 'console'] },
  { id: 'workspace', label: 'Workspace', icon: WorkspaceContextIcon, description: 'Manage saved teams and shared workspace knowledge.', tabs: ['context'] },
  { id: 'appearance', label: 'Appearance', icon: PaletteIcon, description: 'Personalize the look, readability and motion of the IDE.', tabs: ['appearance'] },
  { id: 'notifications', label: 'Notifications', icon: BellIcon, description: 'Choose what reaches you: toasts, desktop notifications, quiet hours and taskbar signals.', tabs: ['notifications'] },
  { id: 'privacy', label: 'Privacy & network', icon: AuthKeyIcon, description: 'Inspect outbound connections and how integrations authenticate.', tabs: ['network'] },
  { id: 'system', label: 'System', icon: OverviewIcon, description: 'Check health, software updates and background jobs.', tabs: ['health', 'background'] },
  { id: 'advanced', label: 'Advanced', icon: AdvancedIcon, description: 'Detailed module configuration. Keep current values unless you understand their impact.', tabs: ['config'] },
];

const TAB_ICONS: Partial<Record<TabId, ComponentType<{ size?: number }>>> = {
  cli: SessionIcon, prompts: WriteIcon, metasession: IntelligenceIcon, console: AdministratorIcon,
  health: OverviewIcon, background: ActivityIcon,
};

/** Moves a single highlight under the selected tab so switching glides rather than jumps. */
function useTabIndicator(activeKey: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    const place = () => {
      // Each tab list always renders exactly one selected tab.
      const active = list.querySelector<HTMLElement>('[aria-selected="true"]')!;
      list.style.setProperty('--indicator-x', `${active.offsetLeft}px`);
      list.style.setProperty('--indicator-w', `${active.offsetWidth}px`);
      list.style.setProperty('--indicator-y', `${active.offsetTop}px`);
      list.style.setProperty('--indicator-h', `${active.offsetHeight}px`);
      if (list.dataset.indicator !== 'ready') {
        // Commit the first position before enabling the glide, so a freshly
        // mounted bar never animates in from the left edge.
        void list.offsetWidth;
        list.dataset.indicator = 'ready';
      }
    };
    place();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(place);
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeKey]);
  return ref;
}

export function SettingsView({ worktreesRequest, capacityRequest }: { worktreesRequest?: number; capacityRequest?: number } = {}) {
  const api = useApi();
  const { data, loading, error, cause, reload } = useAsync(
    () => api.getConfig(),
    [],
    'config',
  );
  const [drafts, setDrafts] = usePersistentState('cw-settings-drafts', {}, {
    validate: isSettingsDraftStore,
  });
  const [tab, setTab] = useState<TabId>(TABS[0]!.id);
  const [searchTarget, setSearchTarget] = useState<{ namespace: string; key: string } | null>(null);
  const [searchReveal, setSearchReveal] = useState<{ id: string; request: number } | null>(null);
  const [searchDrafts, setSearchDrafts] = usePersistentState('cw-settings-search-drafts', {}, { validate: isSettingsDraftStore });
  const category = CATEGORIES.find((entry) => entry.tabs.includes(tab))!;
  const CategoryIcon = category.icon;
  const categoryNav = useTabIndicator(category.id);
  const sectionNav = useTabIndicator(tab);
  useEffect(() => { if (capacityRequest !== undefined) setTab('metasession'); }, [capacityRequest]);
  useViewSection('settings', (section) => {
    const target = TABS.find((entry) => entry.id === section);
    if (target) setTab(target.id);
  });
  const [promptAnchor, setPromptAnchor] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [toolsOpen, setToolsOpen] = useState(false);
  const [providerNamespaces, setProviderNamespaces] = useState<string[]>([]);
  const [subTab, setSubTab] = useState<string | null>(null);
  const { data: catalog, error: catalogError, loading: catalogLoading } = useAsync(
    () => api.getCommandCatalog(), [], 'command-catalog',
  );
  const commandFields = useMemo(() => toolFields(catalog ?? []), [catalog]);
  const editorData = useMemo(() => data ? projectToolConfig(data, commandFields) : null, [data, commandFields]);
  const rawSearch = searchTarget !== null && commandFields.has(searchTarget.namespace)
    && !commandFields.get(searchTarget.namespace)!.includes(searchTarget.key);
  const selectedData = rawSearch ? data : editorData;
  const selectedDrafts = rawSearch ? searchDrafts : drafts;
  const setSelectedDrafts = rawSearch ? setSearchDrafts : setDrafts;
  const [restartPending, setRestartPending] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [restartError, setRestartError] = useState<string | null>(null);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [version, setVersion] = useState<string | null>(null);
  const bridge = desktopBridge();
  useEffect(() => {
    if (worktreesRequest !== undefined) setTab('health');
  }, [worktreesRequest]);
  useEffect(() => {
    if (worktreesRequest === undefined || tab !== 'health') return;
    const timer = requestAnimationFrame(() =>
      document.getElementById('settings-worktrees-target')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
    return () => cancelAnimationFrame(timer);
  }, [worktreesRequest, tab]);

  // Deep-link into a specific prompt entry: either from a fresh mount (another
  // view stashed the anchor) or from a live event while Settings is open.
  useEffect(() => {
    const initial = takePromptSettingsAnchor();
    if (initial) {
      setTab('prompts');
      setPromptAnchor(initial);
    }
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<OpenPromptSettingsDetail>).detail;
      setTab('prompts');
      // Force the effect to re-run even if the same anchor is requested twice.
      setPromptAnchor(null);
      requestAnimationFrame(() => setPromptAnchor(detail?.anchorId ?? null));
    };
    window.addEventListener(OPEN_PROMPT_SETTINGS_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_PROMPT_SETTINGS_EVENT, onOpen);
  }, []);
  useEffect(() => {
    if (!editorData) {
      return;
    }
    setDrafts((prev) =>
      reconcileSettingsDraftStore(prev, editorData.current, editorData.schema),
    );
  }, [editorData, setDrafts]);

  useEffect(() => {
    let active = true;
    bridge?.getVersion?.().then(
      (v) => {
        if (active) {
          setVersion(v);
        }
      },
      () => {
        /* version is optional; ignore bridge errors */
      },
    );
    return () => {
      active = false;
    };
  }, [bridge]);

  const configTabs = useMemo(
    () => (data ? buildConfigTabs(data.namespaces.filter((namespace) =>
      !['copilot', 'agency', 'claude', 'provider-selection'].includes(namespace) && !commandFields.has(namespace))) : []),
    [data, commandFields],
  );
  const activeSubTab =
    subTab && configTabs.some((t) => t.id === subTab)
      ? subTab
      : configTabs[0]?.id ?? null;
  const activeNamespaces =
    tab === 'cli'
      ? (editorData?.namespaces ?? []).filter((namespace) => commandFields.has(namespace))
      : (configTabs.find((t) => t.id === activeSubTab)?.namespaces ?? [])
        .filter((namespace) => !['copilot', 'agency', 'claude'].includes(namespace));
  useEffect(() => {
    if (data && searchTarget && rawSearch) {
      const { namespace } = searchTarget;
      setSearchDrafts((prev) => ({ ...prev, ...reconcileSettingsDraftStore(
        prev[namespace] ? { [namespace]: prev[namespace] } : {},
        { [namespace]: data.current[namespace] ?? {} }, data.schema) }));
    }
  }, [data, searchTarget, rawSearch, setSearchDrafts]);
  function openSearchResult(id: string) {
    const destination = SETTINGS_DESTINATIONS.find((entry) => entry.id === id);
    if (destination) {
      setSearchTarget(null);
      // Results are reachable only from the Search category, whose navigation clears
      // any earlier reveal, so every reveal is a fresh first request.
      setSearchReveal({ id: destination.id, request: 1 });
      setTab(destination.tab);
    } else {
      const separator = id.indexOf('.');
      const namespace = id.slice(0, separator);
      const key = id.slice(separator + 1);
      if (separator < 1 || !data?.schema?.[namespace]?.fields?.[key]) return;
      setTab('config');
      setSearchTarget({ namespace, key });
    }
    requestAnimationFrame(() => document.getElementById('settings-content-target')?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }));
  }

  const logDirectory =
    typeof data?.current.logging?.directory === 'string'
      ? (data.current.logging.directory as string)
      : null;
  const logLevel =
    typeof data?.current.logging?.level === 'string'
      ? (data.current.logging.level as string)
      : null;

  function onSaved(result: ConfigUpdateResult) {
    if (result.requiresRestart) {
      setRestartPending(true);
    }
    const paths = commandFields.get(result.namespace);
    setDrafts((prev) => applyConfigUpdateToDraftStore(prev, paths
      ? { ...result, effective: projectToolValues(result.effective, paths) } : result, editorData?.schema));
    reload();
  }

  async function restart() {
    setConfirmRestart(false);
    setRestarting(true);
    setRestartError(null);
    try {
      if (await bridge?.relaunch?.() !== true) {
        throw new Error('Restart was not confirmed');
      }
    } catch {
      setRestarting(false);
      setRestartError('Restart not confirmed. Wait for active work to finish, then try again. Your saved settings will apply after a successful restart.');
    }
  }

  function renderNamespace(namespace: string, embedded = false) {
    // Namespaces are rendered only after the configuration has loaded.
    const source = editorData!;
    const values = source.current[namespace] ?? {};
    const fieldsMeta = source.schema?.[namespace]?.fields;
    const overrideKeys = new Set(Object.keys(source.overrides[namespace] ?? {}));
    return <NamespaceEditor key={namespace} namespace={namespace} embedded={embedded}
      values={values}
      fieldsMeta={fieldsMeta}
      overrideKeys={overrideKeys} overridden={overrideKeys.size > 0}
      query={query.trim().toLowerCase()}
      draftState={namespaceDraftState(drafts, namespace, values, fieldsMeta)}
      onDraftChange={(key, next) => setDrafts((prev) => ({
        ...prev, [namespace]: updateNamespaceDraftValue(namespaceDraftState(prev, namespace, values, fieldsMeta), key, next),
      }))}
      onDiscardConflicts={(keys) => setDrafts((prev) => ({
        ...prev, [namespace]: discardNamespaceDraftConflicts(
          namespaceDraftState(prev, namespace, values, fieldsMeta), buildFields(values, fieldsMeta), keys,
        ),
      }))}
      onSaved={onSaved} />;
  }

  const target = tab === 'config' && searchTarget && selectedData ? {
    ...searchTarget,
    values: selectedData.current[searchTarget.namespace] ?? {},
    fieldsMeta: selectedData.schema?.[searchTarget.namespace]?.fields,
    overrides: Object.keys(selectedData.overrides[searchTarget.namespace] ?? {}),
  } : null;

  return (
    <>
      <h1 className="sr-only">Settings</h1>
      {confirmRestart && (
        <ConfirmDialog
          title="Restart the app?"
          confirmLabel="Yes, restart"
          cancelLabel="Keep working"
          danger
          busy={restarting}
          onConfirm={() => void restart()}
          onCancel={() => setConfirmRestart(false)}
          message={
            <div>
              <p>
                Restarting ends every running CLI session and terminal in this
                window. Any in-progress agent work or unsent prompts will be
                interrupted.
              </p>
              <p className="muted">
                Your saved settings apply once the app comes back up.
              </p>
            </div>
          }
        />
      )}
      {restartPending && (
        <div className="settings-restart-banner" role="status">
          <div>
            <strong>Restart required</strong>
            <p className="page-subtitle">
              Configuration changes are saved and apply the next time the app
              starts.
            </p>
            {restartError && <p role="alert">{restartError}</p>}
          </div>
          {bridge ? (
            <Button onClick={() => setConfirmRestart(true)} disabled={restarting}>
              {restarting ? (
                <>
                  <Spinner size={13} label="Restarting" /> Restarting…
                </>
              ) : (
                'Restart now'
              )}
            </Button>
          ) : (
            <span className="muted">Restart the app to apply.</span>
          )}
        </div>
      )}

      <div className="settings-layout">
      <div ref={categoryNav} className="settings-categories" role="tablist" aria-orientation="vertical" aria-label="Settings categories">
        {CATEGORIES.map((entry) => {
          const Icon = entry.icon;
          return <button key={entry.id} type="button" role="tab"
            aria-selected={category.id === entry.id} className={`settings-category${category.id === entry.id ? ' is-active' : ''}`}
            onClick={() => { setSearchTarget(null); setSearchReveal(null); setTab(entry.tabs[0]!); }}><Icon size={15} />{entry.label}</button>;
        })}
        <span className="settings-tab-indicator" aria-hidden />
      </div>
      <div className="settings-main">
      <header key={category.id} id="settings-content-target" className="settings-category-header">
        <span className="settings-category-badge" aria-hidden><CategoryIcon size={18} /></span>
        <div>
          <h2 className="settings-category-title">{category.label}</h2>
          <p className="settings-category-description">{category.description}</p>
        </div>
      </header>
      <div hidden={tab !== 'search'}><SettingsSearch schema={data?.schema ?? {}} onOpen={openSearchResult} /></div>
      {target && <Card>
        <div className="page-header"><h2 className="page-title">Selected setting: {fieldLabel(target.key)}</h2>
          <Button variant="ghost" onClick={() => setSearchTarget(null)}>Close selected setting</Button></div>
        <p className="field-hint">Advanced configuration in {target.namespace}. Save changes only edited values; Reset restores the entire module. Unfinished edits are preserved on this device.</p>
        {!Object.hasOwn(target.values, target.key) ? <p role="note" className="field-hint">
          {data?.schema?.[target.namespace]?.fields?.[target.key]?.description ?? `${target.namespace}.${target.key}`}
          {' '}This setting is not currently initialized. Its schema is searchable, but this editor only changes effective values.
          Use the module's supported configuration workflow to initialize it.
        </p> : <NamespaceEditor key={target.namespace} namespace={target.namespace} embedded
          values={target.values} fieldsMeta={target.fieldsMeta}
          overrideKeys={new Set(target.overrides)}
          overridden={target.overrides.length > 0}
          query={`${target.namespace}.${target.key}`.toLowerCase()}
          draftState={namespaceDraftState(selectedDrafts, target.namespace, target.values, target.fieldsMeta)}
          onDraftChange={(key, next) => setSelectedDrafts((prev) => ({ ...prev, [target.namespace]: updateNamespaceDraftValue(
            namespaceDraftState(prev, target.namespace, target.values, target.fieldsMeta), key, next) }))}
          onDiscardConflicts={(keys) => setSelectedDrafts((prev) => ({ ...prev, [target.namespace]: discardNamespaceDraftConflicts(
            namespaceDraftState(prev, target.namespace, target.values, target.fieldsMeta),
            buildFields(target.values, target.fieldsMeta), keys) }))}
          onSaved={(result) => {
            if (rawSearch) {
              setSearchDrafts((prev) => applyConfigUpdateToDraftStore(prev, result, selectedData!.schema));
              if (result.requiresRestart) setRestartPending(true);
              reload();
            } else onSaved(result);
          }} />}
      </Card>}
      {category.tabs.length > 1 && <div ref={sectionNav} className="settings-subsections" role="tablist" aria-label={`${category.label} sections`}>
        {TABS.filter((entry) => category.tabs.includes(entry.id)).map((t) => {
          const Icon = TAB_ICONS[t.id];
          return <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`settings-subsection${tab === t.id ? ' is-active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            {Icon && <Icon size={14} />}
            {t.id === 'health' ? 'Health & updates' : t.label}
          </button>;
        })}
        <span className="settings-tab-indicator" aria-hidden />
      </div>}

      {tab === 'appearance' && (
        <SettingsPage key={searchReveal?.request} searchLabel="Search Appearance settings…">
          <CollapsibleCard
            id="appearance-main"
            revealRequest={searchReveal?.id === 'ui:appearance' ? searchReveal.request : undefined}
            title="Appearance"
            subtitle="Theme, colors, fonts, console and a live preview."
            defaultOpen
            keywords={['theme', 'dark', 'light', 'density', 'font', 'color', 'console', 'terminal', 'preview']}
          >
            <AppearanceSection embedded />
          </CollapsibleCard>
        </SettingsPage>
      )}

      {tab === 'notifications' && (
        <SettingsPage key={searchReveal?.request} searchLabel="Search notification settings…">
          <CollapsibleCard
            id="notifications-main"
            revealRequest={searchReveal?.id === 'ui:notifications' ? searchReveal.request : undefined}
            title="Notifications"
            subtitle="Desktop notifications, toasts per category, quiet hours and taskbar signals."
            defaultOpen
            keywords={['notification', 'toast', 'alert', 'quiet', 'badge', 'taskbar', 'dock', 'sound']}
          >
            <NotificationSettings />
          </CollapsibleCard>
        </SettingsPage>
      )}

      {tab === 'prompts' && (
        <SettingsPage key={searchReveal?.request} searchLabel="Search Prompts & Commands…">
          <CollapsibleCard
            id="prompts-main"
            revealRequest={searchReveal?.id === 'ui:prompts' ? searchReveal.request : undefined}
            title="Prompts & Commands"
            subtitle="Customize the prompts and slash commands used by AI features."
            defaultOpen
            keywords={['prompt', 'command', 'slash', 'template']}
          >
            <PromptsCommandsSection focusAnchor={promptAnchor} embedded />
          </CollapsibleCard>
        </SettingsPage>
      )}

      {((tab === 'config' && !searchTarget) || tab === 'cli') && (
        <div className="settings-panel">
          <Card>
            {tab === 'cli' && <>
              <CliSection onProviders={setProviderNamespaces}
                renderProviderSettings={(provider) => {
                  const namespace = provider.configNamespace ?? provider.id;
                  return data && commandFields.has(namespace) ? <details className="settings-advanced">
                    <summary>Advanced provider settings</summary>{renderNamespace(namespace, true)}
                  </details> : null;
                }} />
              <div className="cli-settings-options">
                <button type="button" className="cli-settings-toggle" aria-expanded={toolsOpen}
                  onClick={() => setToolsOpen(!toolsOpen)}>
                  <ChevronIcon size={14} open={toolsOpen} /> Other tools &amp; commands
                </button>
              </div>
            </>}
            {(tab === 'config' || toolsOpen) && <>
            {tab === 'cli' && <>
              {catalogLoading && (catalog ? <LoadingStatus label="Refreshing tool inventory; showing saved snapshot" /> : <Loader label="Loading tool inventory" />)}
              <ErrorText error={catalogError} />
              {catalog && <ToolsSection entries={catalog.filter((entry) => !entry.config || !providerNamespaces.includes(entry.config.namespace))} query={query} />}
            </>}
            <div className="page-header">
              <div className="page-header-main">
                <IconBadge icon={<ConfigIcon size={22} />} tone="accent" />
                <div>
                  <h2 className="page-title">{tab === 'cli' ? 'Tool configuration' : 'Configuration'}</h2>
                  <p className="page-subtitle">
                    Every module setting, grouped and editable. Values are typed
                    from each module's schema; saved changes apply after a
                    restart. Environment variables still take precedence.
                  </p>
                </div>
              </div>
              <input
                className="input"
                style={{ maxWidth: 260 }}
                placeholder="Filter settings…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            {loading && (data ? <LoadingStatus label="Refreshing configuration; showing saved snapshot" /> : <Loader label="Loading configuration" />)}
            {error && <ErrorState error={cause ?? error} onRetry={reload} />}
            {data && (
              <>
                {tab === 'config' && <div className="config-subtabs" role="tablist">
                  {configTabs.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      aria-selected={activeSubTab === t.id}
                      className={`config-subtab${
                        activeSubTab === t.id ? ' is-active' : ''
                      }`}
                      onClick={() => setSubTab(t.id)}
                    >
                      {t.label}
                      <span className="settings-tab-count">
                        {t.namespaces.length}
                      </span>
                    </button>
                  ))}
                </div>}
                {activeNamespaces.length === 0 && (
                  <EmptyState message="No settings to show." />
                )}
                {activeNamespaces.filter((namespace) => tab !== 'cli' || !providerNamespaces.includes(namespace)).map((namespace) => renderNamespace(namespace))}
              </>
            )}
            </>}
          </Card>
        </div>
      )}

      {tab === 'background' && (
        <SettingsPage key={searchReveal?.request} searchLabel="Search Background jobs…">
          <BackgroundJobsSection />
          <CollapsibleCard id="background-ai-operations" title="Metasession operations"
            subtitle="Saved results, running AI operations and interrupted work."
            keywords={['metasession', 'job', 'operation', 'usage', 'error']}>
            <MetaOperationsSection embedded />
          </CollapsibleCard>
        </SettingsPage>
      )}
      {tab === 'metasession' && (
        <SettingsPage key={searchReveal?.request} searchLabel="Search Metasession settings…">
          <CollapsibleCard
            id="metasession-pools"
            revealRequest={searchReveal?.id === 'ui:metasessions' ? searchReveal.request : undefined}
            title="Metasession pools"
            subtitle="Warm pool size and live per-instance status."
            keywords={['pool', 'warm', 'metasession', 'instance', 'concurrency']}
          >
            <MetasessionPoolsSection embedded />
          </CollapsibleCard>
          <CollapsibleCard
            id="metasession-operations"
            title="Saved AI operations"
            subtitle="Durable results and interrupted work."
            keywords={['operation', 'credits', 'usage', 'result', 'history']}
            defaultOpen={false}
          >
            <MetaOperationsSection embedded />
          </CollapsibleCard>
        </SettingsPage>
      )}

      {tab === 'console' && (
        <SettingsPage key={searchReveal?.request} searchLabel="Search Console control…">
          <CollapsibleCard
            id="console-control"
            revealRequest={searchReveal?.id === 'ui:console' ? searchReveal.request : undefined}
            title="Console control"
            subtitle="What AI consoles may do in the IDE, each switchable on or off."
            keywords={['console', 'control', 'mcp', 'ide', 'hooks', 'approval', 'permissions', 'tools']}
          >
            <ConsoleControlSection />
          </CollapsibleCard>
          <CollapsibleCard
            id="console-answers"
            revealRequest={searchReveal?.id === 'ui:console' ? searchReveal.request : undefined}
            title="Setup questions"
            subtitle="Answers typed for you when a CLI asks a startup question, so new tasks never get stuck."
            keywords={['question', 'answer', 'trust', 'startup', 'stuck', 'prompt']}
          >
            <StartupAnswersSection />
          </CollapsibleCard>
        </SettingsPage>
      )}

      {tab === 'network' && (
        <SettingsPage key={searchReveal?.request} searchLabel="Search Network settings…">
          <CollapsibleCard
            id="network-activity"
            revealRequest={searchReveal?.id === 'ui:network' ? searchReveal.request : undefined}
            title="Network activity"
            subtitle="Outbound integrations and their authentication state."
            keywords={['network', 'integration', 'github', 'azure', 'http', 'auth']}
          >
            <NetworkActivitySection embedded />
          </CollapsibleCard>
        </SettingsPage>
      )}

      {tab === 'context' && (
        <SettingsPage key={searchReveal?.request} searchLabel="Search Workspace context…">
          <CollapsibleCard id="workspace-teams" title="Teams" subtitle="Saved teams and members for PR reviews."
            revealRequest={searchReveal?.id === 'ui:teams' ? searchReveal.request : undefined}
            keywords={['team', 'member', 'roster', 'pull request', 'review']}>
            <TeamsSection />
          </CollapsibleCard>
          <CollapsibleCard
            id="workspace-context"
            revealRequest={searchReveal?.id === 'ui:context' ? searchReveal.request : undefined}
            title="Workspace context"
            subtitle="Global knowledge shared with every repository, feature, and session. Promote durable, workspace-wide conventions here — it is manual-only and never auto-written."
            icon={<WorkspaceContextIcon size={22} />}
            tone="accent"
            keywords={['context', 'shared', 'knowledge', 'convention']}
          >
            <SharedContextPanel
              scope="workspace"
              scopeId=""
              title="Workspace shared context"
            />
          </CollapsibleCard>
        </SettingsPage>
      )}

      {tab === 'health' && (
        <SettingsPage key={`${worktreesRequest}:${searchReveal?.request}`} searchLabel="Search System…">
          <CollapsibleCard
            id="health-overview"
            revealRequest={searchReveal?.id === 'ui:system' ? searchReveal.request : undefined}
            title="System &amp; health"
            subtitle="App info, live backend endpoint latency, subsystem health, and each configured AI provider — all in one place. Restart the app to recover if something is down."
            icon={<InfoIcon size={22} />}
            tone="neutral"
            keywords={['health', 'system', 'status', 'backend', 'provider', 'endpoint', 'latency', 'down', 'degraded', 'restart', 'version', 'uptime']}
            actions={
              bridge?.openDocs && (
                <Button variant="ghost" onClick={() => bridge.openDocs?.()}>
                  Open documentation
                </Button>
              )
            }
          >
            <HealthSection
              embedded
              bridge={bridge}
              version={version}
              logDirectory={logDirectory ?? null}
            />
          </CollapsibleCard>
          <CollapsibleCard
            id="general-updates"
            title="Software updates"
            subtitle="Check for and install new versions of the app."
            keywords={['update', 'version', 'release']}
          >
            <SoftwareUpdateSection embedded />
          </CollapsibleCard>
          <CollapsibleCard
            id="diagnostics-logs"
            title="Logs"
            subtitle="The app writes structured logs to a daily file. Open the folder to inspect or share them when reporting an issue."
            icon={<LogsIcon size={22} />}
            tone="neutral"
            defaultOpen={false}
            keywords={['logs', 'log level', 'directory', 'diagnostics']}
            actions={
              logDirectory && bridge?.revealFile && (
                <Button
                  variant="ghost"
                  onClick={() => bridge.revealFile?.(logDirectory)}
                >
                  Open logs folder
                </Button>
              )
            }
          >
            <dl className="kv">
              <div style={{ display: 'contents' }}>
                <dt>Log level</dt>
                <dd>{logLevel ?? '—'}</dd>
              </div>
            </dl>
          </CollapsibleCard>
          <CollapsibleCard
            id="diagnostics-failures"
            title="Backend & renderer diagnostics"
            subtitle="Recent supervisor, API, and renderer failures with a restart action."
            keywords={['failure', 'crash', 'restart', 'backend', 'renderer']}
            defaultOpen={false}
          >
            <DiagnosticsSection
              version={version}
              logDirectory={logDirectory ?? null}
              bridge={bridge}
              embedded
            />
          </CollapsibleCard>
          <CollapsibleCard
            id="diagnostics-images"
            title="Retained clipboard images"
            subtitle="Manually manage images retained for AI history."
            keywords={['image', 'clipboard', 'retained', 'attachment', 'cleanup']}
            defaultOpen={false}
          >
            <RetainedImagesSection bridge={bridge?.attachments} embedded />
          </CollapsibleCard>
          <CollapsibleCard
            id="diagnostics-text"
            title="Retained pasted text"
            subtitle="Manage text files referenced by large session pastes."
            keywords={['text', 'paste', 'retained', 'attachment', 'cleanup']}
            defaultOpen={false}
          >
            <RetainedTextSection />
          </CollapsibleCard>
          <div id="settings-worktrees-target"><CollapsibleCard
            id="diagnostics-worktrees"
            title="Review worktrees"
            subtitle="Inspect and clean up Review Board worktrees."
            keywords={['worktree', 'review', 'git', 'cleanup']}
            revealRequest={worktreesRequest}
            defaultOpen={false}
          >
            <WorktreesSection embedded />
          </CollapsibleCard></div>
          <CollapsibleCard
            id="diagnostics-advanced"
            title="Advanced"
            subtitle="Detailed module controls are available under Advanced."
            icon={<AdvancedIcon size={22} />}
            tone="neutral"
            keywords={['advanced', 'configuration', 'module']}
            actions={
              <Button variant="ghost" onClick={() => setTab('config')}>
                Open Advanced settings
              </Button>
            }
          >
            <p className="page-subtitle">
              Every module setting is editable under Advanced. Check its impact and safety guidance before changing it.
            </p>
          </CollapsibleCard>
        </SettingsPage>
      )}
      </div>
      </div>
    </>
  );
}
