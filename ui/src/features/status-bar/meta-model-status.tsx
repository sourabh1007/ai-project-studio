import { useMetasessionHealth } from '../../hooks/use-metasession-health.js';
import '../settings/metasession-health.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '../../app/api-context.js';
import { useMicrosoftSignedIn } from '../../hooks/use-microsoft-identity.js';
import { metaModelLabel } from '../../lib/meta-model.js';
import { installedProviders } from '../../lib/providers.js';
import { Button } from '../../components/ui.js';
import type {
  MetaModelOption,
  MetaPoolsStatus,
  MetaSettings,
  ModelInfo,
  ProviderInfo,
} from '../../lib/types.js';

/**
 * Status-bar control showing which provider/model the IDE uses for its
 * metasessions (summaries, PR review, monitors, …) and letting the user change
 * it live. A change applies to all *new* metasessions immediately — no restart.
 */
export function MetaModelStatus(): JSX.Element | null {
  const api = useApi();
  const { health } = useMetasessionHealth();
  // The exposed metasession provider tracks the live default (Agency once a
  // Microsoft identity is signed in, Copilot otherwise). Re-read the settings
  // whenever that identity flips so the label never sticks on the pre-sign-in
  // provider shown at first paint.
  const signedIn = useMicrosoftSignedIn();
  const [settings, setSettings] = useState<MetaSettings | null>(null);
  const [open, setOpen] = useState(false);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [catalog, setCatalog] = useState<MetaModelOption[]>([]);
  const [pools, setPools] = useState<MetaPoolsStatus | null>(null);
  const [draftProvider, setDraftProvider] = useState('');
  const [draftModel, setDraftModel] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    void api
      .getMetaSettings()
      .then((value) => {
        if (alive) setSettings(value);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [api, signedIn]);

  const loadModels = useCallback(
    (providerId: string) => {
      void api
        .listModels(providerId)
        .then((list) => setModels(list))
        .catch(() => setModels([]));
    },
    [api],
  );

  const openPicker = useCallback((current: MetaSettings) => {
    setError(null);
    setDraftProvider(current.providerId);
    setDraftModel(current.model);
    setOpen(true);
    setModels([]);
    loadModels(current.providerId);
    void api
      .listProviders()
      .then((list) => setProviders(installedProviders(list)))
      .catch(() => setProviders([]));
    // Live model catalog (with premium-request cost) from Agency, plus the warm
    // pool snapshot so the picker can show how many metasessions are running.
    void api
      .getMetaModels()
      .then((list) => setCatalog(list))
      .catch(() => setCatalog([]));
    void api
      .getMetaPoolsSummary()
      .then((status) => setPools(status))
      .catch(() => setPools(null));
  }, [api, loadModels]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const onProviderChange = useCallback(
    (providerId: string) => {
      setDraftProvider(providerId);
      setDraftModel('auto');
      setModels([]);
      loadModels(providerId);
    },
    [loadModels],
  );

  const apply = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      const next = await api.updateMetaSettings({
        providerId: draftProvider,
        model: draftModel,
      });
      setSettings(next);
      setOpen(false);
    } catch {
      setError('Could not update the AI model. Try again.');
    } finally {
      setSaving(false);
    }
  }, [api, draftProvider, draftModel]);

  if (!settings) {
    return null;
  }

  const useCatalog =
    catalog.length > 0 && draftProvider === settings.providerId;
  const modelOptions: { id: string; label: string }[] = useCatalog
    ? catalog.map((model) => ({
        id: model.id,
        label: `${model.name}${
          model.usageLabel ? ` · ${model.usageLabel}` : ''
        }${model.priceCategory ? ` · ${model.priceCategory}` : ''}${
          model.enabled ? '' : ' · unavailable'
        }`,
      }))
    : models.length > 0 || draftModel === 'auto'
      ? models
      : [{ id: draftModel, label: draftModel }];

  const attention = health && health.state !== 'healthy' ? health : null;
  const warmEnabled = pools?.enabled ?? false;
  const warmLive = warmEnabled ? (pools?.pool?.live ?? 0) : 0;
  const warmSize = warmEnabled ? (pools?.pool?.size ?? 0) : 0;
  const reserved = warmEnabled ? pools?.reserved : undefined;

  return (
    <div className="statusbar-meta" ref={rootRef}>
      <button
        type="button"
        className="statusbar-item statusbar-meta-trigger"
        onClick={() => (open ? setOpen(false) : openPicker(settings))}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={attention
          ? `Metasessions: ${attention.message}`
          : "AI model powering the IDE's metasessions — click to change (applies to new metasessions)"}
      >
        {attention
          ? <span className={`mh-status-dot is-${attention.state}`} role="img" aria-label={`Metasessions ${attention.state}`} />
          : <span className="statusbar-meta-dot" aria-hidden="true" />}
        {metaModelLabel(settings)}
      </button>
      {open && (
        <div
          className="statusbar-meta-popover"
          role="dialog"
          aria-label="IDE AI model"
        >
          <div className="statusbar-meta-title">IDE metasession AI</div>
          <label className="statusbar-meta-field">
            <span>Provider</span>
            <select
              value={draftProvider}
              onChange={(event) => onProviderChange(event.target.value)}
            >
              {providers.length === 0 && (
                <option value={draftProvider}>{draftProvider}</option>
              )}
              {providers.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.id}
                </option>
              ))}
            </select>
          </label>
          <label className="statusbar-meta-field">
            <span>Model</span>
            <select
              value={draftModel}
              onChange={(event) => setDraftModel(event.target.value)}
            >
              <option value="auto">Auto</option>
              {modelOptions
                .filter((model) => model.id !== 'auto')
                .map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.label}
                  </option>
                ))}
            </select>
          </label>
          {reserved && (
            <div className="statusbar-meta-info">
              <span>IDE pool</span>
              <strong>{`${reserved.live} live / ${reserved.size} reserved`}</strong>
            </div>
          )}
          <div className="statusbar-meta-info">
            <span>{reserved ? 'Agent pool' : 'Metasession instances'}</span>
            <strong>
              {warmEnabled
                ? `${warmLive} live / ${warmSize} ${reserved ? 'max' : 'warm'}`
                : 'Warm pool off'}
            </strong>
          </div>
          {settings.warmPoolEnabled && draftModel !== 'auto' && (
            <p className="statusbar-meta-note">
              A specific model runs on the cold path (warm pool uses the
              default).
            </p>
          )}
          {error && <p className="statusbar-meta-error">{error}</p>}
          <div className="statusbar-meta-actions">
            <Button
              variant="ghost"
              onClick={() => setOpen(false)}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => void apply()}
              disabled={saving}
            >
              {saving ? 'Applying…' : 'Apply'}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
