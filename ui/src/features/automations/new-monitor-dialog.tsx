import { useId, useState, type FormEvent } from 'react';
import { useApi } from '../../app/api-context.js';
import { Button, ErrorText, Modal } from '../../components/ui.js';
import { ChevronLeftIcon } from '../../components/icons.js';
import { intervalOptions } from '../../lib/automation-view.js';
import {
  MONITOR_ACTIONS,
  MONITOR_TEMPLATES,
  actionTextDefault,
  buildMonitorInput,
  initialMonitorForm,
  validateMonitorForm,
  type MonitorActionKind,
  type MonitorField,
  type MonitorFormValues,
  type MonitorTemplate,
} from '../../lib/monitor-templates.js';
import { notify } from '../../lib/toasts.js';
import type { Automation, AutomationMode } from '../../lib/types.js';

/**
 * "New monitor" dialog: pick a starter template, fill only the fields it
 * needs, then create the monitor through `POST /automations`.
 */
export function NewMonitorDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (automation: Automation) => void;
}) {
  const [template, setTemplate] = useState<MonitorTemplate | null>(null);
  return (
    <Modal title="New monitor" size="lg" onClose={onClose} className="monitor-dialog">
      {template === null ? (
        <TemplateGallery onPick={setTemplate} />
      ) : (
        <MonitorForm
          key={template.id}
          template={template}
          onBack={() => setTemplate(null)}
          onCreated={onCreated}
        />
      )}
    </Modal>
  );
}

function TemplateGallery({ onPick }: { onPick: (template: MonitorTemplate) => void }) {
  return (
    <>
      <p className="field-hint">
        Start from a template. You can adjust the check, schedule and action next.
      </p>
      <ul className="monitor-template-grid" aria-label="Monitor templates">
        {MONITOR_TEMPLATES.map((template) => (
          <li key={template.id}>
            <button
              type="button"
              className="monitor-template"
              onClick={() => onPick(template)}
            >
              <span className="monitor-template-title">{template.title}</span>
              <span className="monitor-template-desc">{template.description}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function MonitorForm({
  template,
  onBack,
  onCreated,
}: {
  template: MonitorTemplate;
  onBack: () => void;
  onCreated: (automation: Automation) => void;
}) {
  const api = useApi();
  const baseId = useId();
  const [form, setForm] = useState<MonitorFormValues>(() => initialMonitorForm(template));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [actionEdited, setActionEdited] = useState(false);
  const actionInfo = MONITOR_ACTIONS.find((entry) => entry.kind === form.action)!;

  function update(patch: Partial<MonitorFormValues>) {
    setForm((current) => ({ ...current, ...patch }));
  }

  // The suggested prompt mentions field values (e.g. the repo), so it follows
  // them until the user edits the prompt by hand.
  function updateField(key: string, value: string) {
    setForm((current) => {
      const fields = { ...current.fields, [key]: value };
      return {
        ...current,
        fields,
        actionText: actionEdited ? current.actionText : actionTextDefault(template, current.action, fields),
      };
    });
  }

  function changeAction(action: MonitorActionKind) {
    setActionEdited(false);
    update({ action, actionText: actionTextDefault(template, action, form.fields) });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found = validateMonitorForm(template, form);
    setErrors(found);
    setSubmitError(null);
    if (Object.keys(found).length > 0) {
      return;
    }
    setSubmitting(true);
    try {
      const created = await api.createAutomation(buildMonitorInput(template, form));
      notify({ kind: 'success', title: 'Monitor created', message: created.name, toast: true });
      onCreated(created);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
    }
  }

  const fieldId = (key: string) => `${baseId}-${key}`;
  const errorId = (key: string) => `${baseId}-${key}-error`;
  const describedBy = (key: string, hint?: string) =>
    [errors[key] ? errorId(key) : '', hint ? `${fieldId(key)}-hint` : '']
      .filter(Boolean)
      .join(' ') || undefined;

  function renderInput(field: MonitorField) {
    const props = {
      id: fieldId(field.key),
      value: form.fields[field.key],
      placeholder: field.placeholder,
      'aria-invalid': errors[field.key] ? true : undefined,
      'aria-describedby': describedBy(field.key, field.hint),
      onChange: (event: { target: { value: string } }) => updateField(field.key, event.target.value),
    };
    return field.multiline ? (
      <textarea className="textarea input-mono monitor-textarea" rows={2} {...props} />
    ) : (
      <input className="input" type="text" {...props} />
    );
  }

  return (
    <form className="monitor-form" onSubmit={(event) => void submit(event)} noValidate>
      <div className="monitor-form-head">
        <button type="button" className="ghost-button" onClick={onBack} disabled={submitting}>
          <ChevronLeftIcon size={14} /> Templates
        </button>
        <div>
          <p className="monitor-form-title">{template.title}</p>
          <p className="field-hint">{template.description}</p>
        </div>
      </div>

      <div className="field">
        <label htmlFor={fieldId('name')}>Name</label>
        <input
          id={fieldId('name')}
          className="input"
          type="text"
          value={form.name}
          aria-invalid={errors.name ? true : undefined}
          aria-describedby={describedBy('name')}
          onChange={(event) => update({ name: event.target.value })}
        />
        <FieldError id={errorId('name')} error={errors.name} />
      </div>

      {template.fields.map((field) => (
        <div className="field" key={field.key}>
          <label htmlFor={fieldId(field.key)}>
            {field.label}
            {field.optional && <span className="monitor-optional"> (optional)</span>}
          </label>
          {renderInput(field)}
          {field.hint && (
            <p className="field-hint" id={`${fieldId(field.key)}-hint`}>{field.hint}</p>
          )}
          <FieldError id={errorId(field.key)} error={errors[field.key]} />
        </div>
      ))}

      <div className="monitor-form-row">
        <div className="field">
          <label htmlFor={fieldId('mode')}>When it matches</label>
          <select
            id={fieldId('mode')}
            className="select"
            value={form.mode}
            onChange={(event) => update({ mode: event.target.value as AutomationMode })}
          >
            <option value="short">Act once, then finish</option>
            <option value="long">Keep watching</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor={fieldId('interval')}>Check</label>
          <select
            id={fieldId('interval')}
            className="select"
            value={form.intervalMs}
            onChange={(event) => update({ intervalMs: Number(event.target.value) })}
          >
            {intervalOptions.map((option) => (
              <option key={option.ms} value={option.ms}>{option.label}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="field">
        <label htmlFor={fieldId('action')}>Then</label>
        <select
          id={fieldId('action')}
          className="select"
          value={form.action}
          aria-describedby={`${fieldId('action')}-hint`}
          onChange={(event) => changeAction(event.target.value as MonitorActionKind)}
        >
          {MONITOR_ACTIONS.map((action) => (
            <option key={action.kind} value={action.kind}>{action.label}</option>
          ))}
        </select>
        <p className="field-hint" id={`${fieldId('action')}-hint`}>{actionInfo.description}</p>
      </div>

      {form.action !== 'record' && (
        <div className="field">
          <label htmlFor={fieldId('actionText')}>
            {form.action === 'command' ? 'Command to run' : 'Prompt'}
          </label>
          <textarea
            id={fieldId('actionText')}
            className={`textarea monitor-textarea${form.action === 'command' ? ' input-mono' : ''}`}
            rows={3}
            value={form.actionText}
            aria-invalid={errors.actionText ? true : undefined}
            aria-describedby={describedBy('actionText')}
            onChange={(event) => {
              setActionEdited(true);
              update({ actionText: event.target.value });
            }}
          />
          <FieldError id={errorId('actionText')} error={errors.actionText} />
        </div>
      )}

      <ErrorText error={submitError} />

      <div className="monitor-form-actions">
        <Button variant="ghost" onClick={onBack} disabled={submitting}>Back</Button>
        <Button type="submit" loading={submitting}>Create monitor</Button>
      </div>
    </form>
  );
}

function FieldError({ id, error }: { id: string; error: string | undefined }) {
  return error ? <p className="monitor-field-error" id={id}>{error}</p> : null;
}
