import { useEffect, useState } from 'react';
import { useApi } from '../../app/api-context.js';
import { PlusIcon, TrashIcon } from '../../components/icons.js';
import { newStartupAnswerId, patternProblem, type StartupAnswer } from '../../lib/ide-commands.js';
import './console-control-section.css';

/**
 * Settings › Console control › Setup questions: answers typed for the user when
 * a CLI asks a startup question (trust this folder, press Enter, y/N) before a
 * queued task is sent. Unmatched questions still pause the task and wait for
 * the user, so nothing is ever answered without a rule saying how.
 */
export function StartupAnswersSection() {
  const api = useApi();
  const [answers, setAnswers] = useState<StartupAnswer[] | null>(null);
  const [saved, setSaved] = useState<StartupAnswer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.getStartupAnswers().then(
      ({ answers: next }) => { if (!cancelled) { setAnswers(next); setSaved(next); } },
      (cause: unknown) => { if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause)); },
    );
    return () => { cancelled = true; };
  }, [api]);

  if (!answers) return error ? <p role="alert" className="console-control-error">{error}</p> : <p className="console-control-note">Loading…</p>;
  const update = (index: number, patch: Partial<StartupAnswer>) =>
    setAnswers(answers.map((answer, at) => (at === index ? { ...answer, ...patch } : answer)));
  const problems = answers.map((answer) => patternProblem(answer.pattern));
  const dirty = JSON.stringify(answers) !== JSON.stringify(saved);
  const save = () => {
    setSaving(true);
    setError(null);
    api.saveStartupAnswers(answers).then(
      ({ answers: next }) => { setAnswers(next); setSaved(next); },
      (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)),
    ).finally(() => setSaving(false));
  };

  return (
    <div className="console-control">
      <p className="console-control-note">
        When a CLI shows text matching a pattern while it starts, its keys are typed for you (at most five times per
        launch). Questions no rule matches pause the task until you answer in the console. Keys accept text plus
        {' '}<code>{'{enter}'}</code>, <code>{'{up}'}</code>, <code>{'{down}'}</code>, <code>{'{tab}'}</code> and <code>{'{esc}'}</code>.
      </p>
      <table className="console-control-table">
        <thead><tr><th>Question</th><th>On</th><th aria-label="Remove" /></tr></thead>
        <tbody>
          {answers.map((answer, index) => (
            <tr key={answer.id}>
              <td>
                <input className="input" aria-label="Description" value={answer.label} placeholder="What this answers"
                  onChange={(event) => update(index, { label: event.target.value })} />
                <div className="startup-answer-fields">
                  <label>When the CLI shows
                    <input className="input" aria-label="Pattern" value={answer.pattern} placeholder="Do you trust"
                      onChange={(event) => update(index, { pattern: event.target.value })} />
                  </label>
                  <label>type
                    <input className="input" aria-label="Keys" value={answer.keys} placeholder="{enter}"
                      onChange={(event) => update(index, { keys: event.target.value })} />
                  </label>
                </div>
                {problems[index] && <span className="console-control-error">{problems[index]}</span>}
              </td>
              <td>
                <button type="button" role="switch" aria-checked={answer.enabled} aria-label={`Use ${answer.label || 'this answer'}`}
                  className="console-switch" onClick={() => update(index, { enabled: !answer.enabled })}>
                  <span className="console-switch-track" aria-hidden="true"><span className="console-switch-thumb" /></span>
                </button>
              </td>
              <td>
                <button type="button" className="ghost-button" aria-label={`Remove ${answer.label || 'this answer'}`}
                  onClick={() => setAnswers(answers.filter((_, at) => at !== index))}><TrashIcon size={13} /></button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {error && <p role="alert" className="console-control-error">{error}</p>}
      <div className="startup-answer-actions">
        <button type="button" className="ghost-button"
          onClick={() => setAnswers([...answers, { id: newStartupAnswerId(answers), label: '', pattern: '', keys: '{enter}', enabled: true }])}>
          <PlusIcon size={13} /> Add an answer
        </button>
        <button type="button" className="primary-button" disabled={!dirty || saving || problems.some(Boolean)} onClick={save}>
          {saving ? 'Saving…' : 'Save answers'}
        </button>
      </div>
    </div>
  );
}
