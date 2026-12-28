import { useEffect, useMemo, useState } from 'react';
import { useApi } from '../../app/api-context.js';
import { formatAic, formatTokens } from '../../lib/format.js';
import { formatCount } from '../../lib/usage-chart.js';
import type { ActivityUsage, UsagePeriod, UsageRollup } from '../../lib/types.js';
import type { UsageWindow } from '../../lib/usage-window.js';
import { AiIcon, UsageIcon } from '../../components/icons.js';
import { UsageBarRow, UsageSection } from './usage-charts.js';
import { formatKnownAic, knownNanoAiu, unavailableCharges } from './aic-value.js';

const share = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 100) : 0);

interface SplitPeriod {
  key: string;
  label: string;
  user: number;
  background: number;
}

/** Joins workspace (user-invoked) and IDE (background) periods on their bucket key. */
function splitPeriods(user: UsagePeriod[], background: UsagePeriod[]): SplitPeriod[] {
  const periods = new Map<string, SplitPeriod>();
  const add = (period: UsagePeriod, side: 'user' | 'background') => {
    const entry = periods.get(period.key) ?? { key: period.key, label: period.label, user: 0, background: 0 };
    entry[side] += knownNanoAiu(period) ?? 0;
    periods.set(period.key, entry);
  };
  user.forEach((period) => add(period, 'user'));
  background.forEach((period) => add(period, 'background'));
  return [...periods.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Where AIC went: work the user invoked (workspace sessions) vs background
 * work the IDE ran on its own (metasessions: reviews, summaries, tracking…).
 */
export function AicSplit({ workspace, ide }: { workspace: UsageRollup; ide: UsageRollup }) {
  const user = knownNanoAiu(workspace.totals) ?? 0;
  const background = knownNanoAiu(ide.totals) ?? 0;
  const total = user + background;
  const periods = useMemo(() => splitPeriods(workspace.periods, ide.periods), [workspace.periods, ide.periods]);
  const max = periods.reduce((m, p) => Math.max(m, p.user + p.background), 0);
  const missing = unavailableCharges(workspace.totals) + unavailableCharges(ide.totals);
  return (
    <UsageSection icon={<UsageIcon size={16} />} title="AIC: you vs background" className="aic-split"
      hint="User-invoked workspace sessions vs IDE metasessions">
      <div className="aic-split-meter" role="img"
        aria-label={`User-invoked ${formatAic(user)} AIC (${share(user, total)}%), background ${formatAic(background)} AIC (${share(background, total)}%)`}>
        <span className="aic-split-fill is-user" style={{ flexGrow: total > 0 ? user : 1, flexBasis: 0 }} />
        <span className="aic-split-fill is-background" style={{ flexGrow: total > 0 ? background : 1, flexBasis: 0 }} />
      </div>
      <div className="aic-split-legend">
        <span><i className="aic-swatch is-user" aria-hidden="true" />You (workspace sessions) <b className="dash-num">{formatKnownAic(workspace.totals)} AIC</b> · {share(user, total)}%</span>
        <span><i className="aic-swatch is-background" aria-hidden="true" />Background (IDE metasessions) <b className="dash-num">{formatKnownAic(ide.totals)} AIC</b> · {share(background, total)}%</span>
      </div>
      {missing > 0 && (
        <p className="field-hint">{formatCount(missing)} {missing === 1 ? 'charge has' : 'charges have'} no reported AIC yet; totals marked + are lower bounds.</p>
      )}
      {periods.length > 0 && (
        <div className="aic-split-periods" aria-label="AIC per period, you vs background">
          {periods.map((period) => (
            <div key={period.key} className="aic-split-row"
              title={`${period.label}: you ${formatAic(period.user)} AIC, background ${formatAic(period.background)} AIC`}>
              <span className="usage-bar-label">{period.label}</span>
              <span className="aic-split-track" aria-hidden="true">
                <span className="aic-split-fill is-user" style={{ width: `${max > 0 ? (period.user / max) * 100 : 0}%` }} />
                <span className="aic-split-fill is-background" style={{ width: `${max > 0 ? (period.background / max) * 100 : 0}%` }} />
              </span>
              <span className="usage-bar-value dash-num">{formatAic(period.user + period.background)} AIC</span>
            </div>
          ))}
        </div>
      )}
    </UsageSection>
  );
}

/** AIC per background activity (Review Board, summaries, planner tracking…), with each step. */
export function ActivityAic({ window, signal }: { window: UsageWindow; signal: number }) {
  const api = useApi();
  const [activities, setActivities] = useState<ActivityUsage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    api.getIdeOperationUsage(window).then(
      (result) => { if (!cancelled) { setActivities(result.activities); setError(null); } },
      (err: unknown) => { if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load activity AIC'); },
    );
    return () => { cancelled = true; };
  }, [api, window, signal]);
  const max = (activities ?? []).reduce((m, a) => Math.max(m, a.nanoAiu), 0);
  return (
    <UsageSection icon={<AiIcon size={16} />} title="AIC by activity" className="aic-activities"
      hint="What background metasessions spent AIC on">
      {error && <p className="muted" role="status">Couldn't load activity AIC: {error}</p>}
      {!error && activities === null && <p className="muted" role="status">Loading activity AIC…</p>}
      {activities?.length === 0 && <p className="muted">No background operations in this window.</p>}
      {activities && activities.length > 0 && (
        <div className="usage-bars">
          {activities.map((activity) => {
            const expanded = open === activity.activity;
            return (
              <div key={activity.activity} className="aic-activity">
                <button type="button" className="aic-activity-toggle" aria-expanded={expanded}
                  onClick={() => setOpen(expanded ? null : activity.activity)}>
                  <UsageBarRow label={activity.activity} value={activity.nanoAiu} max={max}
                    display={<>{formatAic(activity.nanoAiu)}{activity.unavailable > 0 ? '+' : ''} AIC</>}
                    sub={`${formatCount(activity.operations)} ${activity.operations === 1 ? 'run' : 'runs'}`} />
                </button>
                {expanded && (
                  <ul className="aic-activity-details">
                    <li className="muted">{formatTokens(activity.inputTokens)} input · {formatTokens(activity.outputTokens)} output tokens
                      {activity.unavailable > 0 && ` · ${formatCount(activity.unavailable)} without reported AIC`}</li>
                    {activity.details.map((detail) => (
                      <li key={detail.label}>
                        <span>{detail.label}</span>
                        <span className="dash-num">{formatAic(detail.nanoAiu)}{detail.unavailable > 0 ? '+' : ''} AIC · {formatCount(detail.operations)}×</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}
    </UsageSection>
  );
}
