import { useEffect, useId, useMemo, useState } from 'react';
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
  fieldHelp,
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
  InfoIcon,
  WorkspaceContextIcon,
  LogsIcon,
  ConfigIcon,
  AdvancedIcon,
  ChevronIcon,
} from '../../components/icons.js';
import { ErrorState } from '../../components/error-state.js';
import { Loader, LoadingStatus, Spinner } from '../../components/loading.js';
import { SelfHealButton } from '../../components/self-heal-button.js';
import { SharedContextPanel } from '../shared-context/shared-context-panel.js';
import { AutomationReadinessNotice, useAutomationReadiness } from '../../app/automation-readiness.js';
import { SoftwareUpdateSection } from '../updates/software-update-section.js';
import { CliSection } from './cli-section.js';
import { AppearanceSection } from './appearance-section.js';
import { NetworkActivitySection } from './network-activity-section.js';
import { DiagnosticsSection } from './diagnostics-section.js';
import { HealthSection } from './health-section.js';
import { BackgroundJobsSection } from './background-jobs-section.js';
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

function fallbackDraftState(
  values: Record<string, ConfigValue>,
  fieldsMeta: Record<string, FieldMeta> | undefined,
): NamespaceDraftState {
  return createNamespaceDraftState(buildFields(values, fieldsMeta));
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

  return (
    <div className="config-field-row">
      <div className="config-field-label">
        <label className="config-field-name" htmlFor={controlId} id={labelId}>
          {label}
        </label>
        {!compactHelp && <code className="config-field-key">{field.key}</code>}
        {!compactHelp && <span className="config-field-desc" id={descriptionId}>
          {fieldHelp(field)}
        </span>}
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
        <p>{fieldHelp(field)}</p>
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
  | 'appearance'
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

// Editable settings first, then Appearance, then informational pages.
const TABS: TabDef[] = [
  { id: 'cli', label: 'Tools & CLIs' },
  { id: 'prompts', label: 'Prompts & Commands' },
  { id: 'metasession', label: 'Metasession' },
  { id: 'console', label: 'Console control' },
  { id: 'context', label: 'Workspace context' },
  { id: 'config', label: 'Configuration' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'network', label: 'Network' },
  { id: 'background', label: 'Background jobs' },
  { id: 'health', label: 'System' },
];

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
  useEffect(() => { if (capacityRequest !== undefined) setTab('metasession'); }, [capacityRequest]);
  const [promptAnchor, setPromptAnchor] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [toolsOpen, setToolsOpen] = useState(false);
  const [providerNamespaces, setProviderNamespaces] = useState<string[]>([]);
  const [subTab, setSubTab] = useState<string | null>(null);
  const { data: catalog, error: catalogError, loading: catalogLoading, reload: reloadCatalog } = useAsync(
    () => api.getCommandCatalog(), [], 'command-catalog',
  );
  const commandFields = useMemo(() => toolFields(catalog ?? []), [catalog]);
  const editorData = useMemo(() => data ? projectToolConfig(data, commandFields) : null, [data, commandFields]);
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
    const overrideKeys = new Set(Object.keys(editorData?.overrides[namespace] ?? {}));
    return <NamespaceEditor key={namespace} namespace={namespace} embedded={embedded}
      values={editorData?.current[namespace] ?? {}}
      fieldsMeta={editorData?.schema?.[namespace]?.fields}
      overrideKeys={overrideKeys} overridden={overrideKeys.size > 0}
      query={query.trim().toLowerCase()}
      draftState={drafts[namespace] ?? fallbackDraftState(
        editorData?.current[namespace] ?? {}, editorData?.schema?.[namespace]?.fields,
      )}
      onDraftChange={(key, next) => setDrafts((prev) => ({
        ...prev, [namespace]: updateNamespaceDraftValue(
          prev[namespace] ?? fallbackDraftState(editorData?.current[namespace] ?? {}, editorData?.schema?.[namespace]?.fields),
          key, next,
        ),
      }))}
      onDiscardConflicts={(keys) => setDrafts((prev) => {
        const fields = buildFields(editorData?.current[namespace] ?? {}, editorData?.schema?.[namespace]?.fields);
        const current = prev[namespace] ?? fallbackDraftState(editorData?.current[namespace] ?? {}, editorData?.schema?.[namespace]?.fields);
        return { ...prev, [namespace]: discardNamespaceDraftConflicts(current, fields, keys) };
      })}
      onSaved={onSaved} />;
  }

  return (
    <>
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

      <div className="settings-tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`settings-tab${tab === t.id ? ' is-active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
            {t.id === 'config' && data && (
              <span className="settings-tab-count">{data.namespaces.length}</span>
            )}
          </button>
        ))}
      </div>

      {tab === 'appearance' && (
        <SettingsPage searchLabel="Search Appearance settings…">
          <CollapsibleCard
            id="appearance-main"
            title="Appearance"
            subtitle="Theme, colors, fonts, console and a live preview."
            defaultOpen
            keywords={['theme', 'dark', 'light', 'density', 'font', 'color', 'console', 'terminal', 'preview']}
          >
            <AppearanceSection embedded />
          </CollapsibleCard>
        </SettingsPage>
      )}

      {tab === 'prompts' && (
        <SettingsPage searchLabel="Search Prompts & Commands…">
          <CollapsibleCard
            id="prompts-main"
            title="Prompts & Commands"
            subtitle="Customize the prompts and slash commands used by AI features."
            defaultOpen
            keywords={['prompt', 'command', 'slash', 'template']}
          >
            <PromptsCommandsSection focusAnchor={promptAnchor} embedded />
          </CollapsibleCard>
        </SettingsPage>
      )}

      {(tab === 'config' || tab === 'cli') && (
        <div className="settings-panel">
          <Card>
            {tab === 'cli' && <>
              <CliSection onProviders={setProviderNamespaces} onConfigChanged={() => { reload(); reloadCatalog(); }}
                renderProviderSettings={(provider) => {
                  const namespace = provider.configNamespace ?? provider.id;
                  return data && commandFields.has(namespace) ? renderNamespace(namespace, true) : null;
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
        <SettingsPage searchLabel="Search Background jobs…">
          <BackgroundJobsSection />
          <CollapsibleCard id="background-ai-operations" title="Metasession operations"
            subtitle="Saved results, running AI operations and interrupted work."
            keywords={['metasession', 'job', 'operation', 'usage', 'error']}>
            <MetaOperationsSection embedded />
          </CollapsibleCard>
        </SettingsPage>
      )}
      {tab === 'metasession' && (
        <SettingsPage searchLabel="Search Metasession settings…">
          <CollapsibleCard
            id="metasession-pools"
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
          >
            <MetaOperationsSection embedded />
          </CollapsibleCard>
        </SettingsPage>
      )}

      {tab === 'console' && (
        <SettingsPage searchLabel="Search Console control…">
          <CollapsibleCard
            id="console-control"
            title="Console control"
            subtitle="What AI consoles may do in the IDE, each switchable on or off."
            keywords={['console', 'control', 'mcp', 'ide', 'hooks', 'approval', 'permissions', 'tools']}
          >
            <ConsoleControlSection />
          </CollapsibleCard>
          <CollapsibleCard
            id="console-answers"
            title="Setup questions"
            subtitle="Answers typed for you when a CLI asks a startup question, so new tasks never get stuck."
            keywords={['question', 'answer', 'trust', 'startup', 'stuck', 'prompt']}
          >
            <StartupAnswersSection />
          </CollapsibleCard>
        </SettingsPage>
      )}

      {tab === 'network' && (
        <SettingsPage searchLabel="Search Network settings…">
          <CollapsibleCard
            id="network-activity"
            title="Network activity"
            subtitle="Outbound integrations and their authentication state."
            keywords={['network', 'integration', 'github', 'azure', 'http', 'auth']}
          >
            <NetworkActivitySection embedded />
          </CollapsibleCard>
        </SettingsPage>
      )}

      {tab === 'context' && (
        <SettingsPage searchLabel="Search Workspace context…">
          <CollapsibleCard
            id="workspace-context"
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
        <SettingsPage key={worktreesRequest} searchLabel="Search System…">
          <CollapsibleCard
            id="health-overview"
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
          >
            <RetainedImagesSection bridge={bridge?.attachments} embedded />
          </CollapsibleCard>
          <CollapsibleCard
            id="diagnostics-text"
            title="Retained pasted text"
            subtitle="Manage text files referenced by large session pastes."
            keywords={['text', 'paste', 'retained', 'attachment', 'cleanup']}
          >
            <RetainedTextSection />
          </CollapsibleCard>
          <div id="settings-worktrees-target"><CollapsibleCard
            id="diagnostics-worktrees"
            title="Review worktrees"
            subtitle="Inspect and clean up Review Board worktrees."
            keywords={['worktree', 'review', 'git', 'cleanup']}
            revealRequest={worktreesRequest}
          >
            <WorktreesSection embedded />
          </CollapsibleCard></div>
          <CollapsibleCard
            id="diagnostics-advanced"
            title="Advanced"
            subtitle="Looking for a specific setting? Every module is editable under the Configuration tab."
            icon={<AdvancedIcon size={22} />}
            tone="neutral"
            keywords={['advanced', 'configuration', 'module']}
            actions={
              <Button variant="ghost" onClick={() => setTab('config')}>
                Open Configuration
              </Button>
            }
          >
            <p className="page-subtitle">
              Every module setting is editable under the Configuration tab.
            </p>
          </CollapsibleCard>
        </SettingsPage>
      )}
    </>
  );
}
