import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '../../app/api-context.js';
import { Button, Modal, StatusBadge } from '../../components/ui.js';
import { RefreshIcon } from '../../components/icons.js';
import type { MetaOperation, MetaOperationPage, MetaOperationSummary } from './meta-operation-types.js';

export interface MetaOperationsSectionProps {
  featureId?: string;
  sessionId?: string;
  automationId?: string;
  embedded?: boolean;
}

function credits(operation: MetaOperationSummary | MetaOperation): string {
  if (operation.usage?.credits != null) return `${operation.usage.credits} credits`;
  return operation.usageState === 'unsupported' ? 'Usage unsupported' : 'Credits unknown';
}

type OpState = MetaOperation['state'];

/**
 * Maps a raw operation state to the app's canonical status tone (via a status
 * string {@link StatusBadge} understands) plus a plain-language caption. This
 * turns a wall of repeated "failed"/"interrupted" tokens into something a user
 * can actually read: a coloured badge and a sentence saying what it means.
 */
const STATE_META: Record<OpState, { badgeStatus: string; label: string; caption: string }> = {
  pending: { badgeStatus: 'pending', label: 'Pending', caption: 'Queued — has not started yet.' },
  running: { badgeStatus: 'running', label: 'Running', caption: 'In progress right now.' },
  completed: { badgeStatus: 'completed', label: 'Completed', caption: 'Finished and captured a durable result.' },
  interrupted: { badgeStatus: 'warning', label: 'Interrupted', caption: 'Stopped before finishing — some effects may already have happened.' },
  failed: { badgeStatus: 'failed', label: 'Failed', caption: 'Ended with an error before producing a result.' },
};

/** Human-friendly "time ago"; returns '' for missing or unparseable stamps. */
function timeAgo(iso: string | null): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const abs = Math.abs(Date.now() - ms);
  const minute = 60_000, hour = 60 * minute, day = 24 * hour;
  if (abs < minute) return 'just now';
  if (abs < hour) return `${Math.round(abs / minute)}m ago`;
  if (abs < day) return `${Math.round(abs / hour)}h ago`;
  if (abs < 30 * day) return `${Math.round(abs / day)}d ago`;
  return new Date(ms).toLocaleDateString();
}

/** Elapsed wall-clock between start and finish; '' when either is unknown. */
function durationLabel(startedAt: string | null, finishedAt: string | null): string {
  if (!startedAt || !finishedAt) return '';
  const start = Date.parse(startedAt), end = Date.parse(finishedAt);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return '';
  const seconds = Math.round((end - start) / 1000);
  if (seconds < 1) return '<1s';
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60), remSec = seconds % 60;
  if (minutes < 60) return remSec ? `${minutes}m ${remSec}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60), remMin = minutes % 60;
  return remMin ? `${hours}h ${remMin}m` : `${hours}h`;
}

/** The provider/metasession id that actually ran the operation, if known. */
function sessionInfo(operation: MetaOperationSummary): { label: string; id: string } | null {
  const id = operation.providerSessionId ?? operation.sessionId ?? operation.sessionIds[0] ?? null;
  if (!id) return null;
  return { label: operation.transport === 'warm-acp' ? 'Metasession' : 'Session', id };
}

/** Short, hoverable form of a long session/metasession UUID. */
function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}

/** Token counts when the provider reported them, else ''. */
function tokenLabel(operation: MetaOperationSummary): string {
  const input = operation.usage?.inputTokens, output = operation.usage?.outputTokens;
  if (input == null && output == null) return '';
  return `${input ?? 0} in / ${output ?? 0} out`;
}

/** Ordered, non-zero counts of the loaded operations by state. */
function stateCounts(items: MetaOperationSummary[]): Array<{ state: OpState; count: number }> {
  const order: OpState[] = ['running', 'pending', 'interrupted', 'failed', 'completed'];
  return order
    .map((state) => ({ state, count: items.filter((item) => item.state === state).length }))
    .filter((entry) => entry.count > 0);
}

export function MetaOperationsSection({ featureId, sessionId, automationId, embedded }: MetaOperationsSectionProps) {
  const api = useApi();
  const [page, setPage] = useState<MetaOperationPage>({ items: [], nextCursor: null });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [detail, setDetail] = useState<{ id: string; operation: MetaOperation | null; failed: boolean } | null>(null);
  const [filter, setFilter] = useState<OpState | null>(null);
  const listGeneration = useRef(0);
  const detailGeneration = useRef(0);

  const loadPage = useCallback(async (after: string | null) => {
    const generation = ++listGeneration.current;
    setLoading(true); setError(false);
    try {
      const result = await api.listMetaOperations({ featureId, sessionId, automationId, after });
      if (generation !== listGeneration.current) return;
      setPage((current) => ({ items: after === null ? result.items : [...current.items, ...result.items], nextCursor: result.nextCursor }));
    } catch {
      if (generation === listGeneration.current) setError(true);
    } finally {
      if (generation === listGeneration.current) setLoading(false);
    }
  }, [api, featureId, sessionId, automationId]);

  useEffect(() => {
    setPage({ items: [], nextCursor: null });
    setDetail(null); detailGeneration.current += 1;
    void loadPage(null);
    return () => { listGeneration.current += 1; detailGeneration.current += 1; };
  }, [loadPage]);

  const open = async (id: string) => {
    const generation = ++detailGeneration.current;
    setDetail({ id, operation: null, failed: false });
    try {
      const operation = await api.getMetaOperation(id);
      if (generation === detailGeneration.current) setDetail({ id, operation, failed: false });
    } catch {
      if (generation === detailGeneration.current) setDetail({ id, operation: null, failed: true });
    }
  };
  const close = () => { detailGeneration.current += 1; setDetail(null); };

  const counts = stateCounts(page.items);
  const shown = filter ? page.items.filter((item) => item.state === filter) : page.items;

  const body = (
    <>
      {embedded && (
        <Button variant="ghost" className="meta-ops-refresh" disabled={loading} onClick={() => void loadPage(null)}>
          <RefreshIcon size={14} /> Refresh operations
        </Button>
      )}

      {counts.length > 0 && (
        <div className="meta-ops-summary" role="group" aria-label="Filter operations by state">
          {counts.map(({ state, count }) => (
            <button key={state} type="button" className="meta-ops-filter" aria-pressed={filter === state}
              title={filter === state ? 'Show all operations' : `Show only ${STATE_META[state].label.toLowerCase()} operations`}
              onClick={() => setFilter(filter === state ? null : state)}>
              <StatusBadge status={STATE_META[state].badgeStatus} label={`${count} ${STATE_META[state].label.toLowerCase()}`} />
            </button>
          ))}
          {filter && <button type="button" className="meta-ops-filter-clear" onClick={() => setFilter(null)}>Show all</button>}
        </div>
      )}

      {loading && <p role="status" className="meta-ops-note">Loading operations…</p>}
      {error && (
        <div role="alert" className="meta-ops-callout meta-ops-callout-error">
          Unable to load saved operations. Use Refresh operations to retry.
        </div>
      )}
      {!loading && !error && page.items.length === 0 && (
        <div className="meta-ops-callout meta-ops-empty">No saved operations.</div>
      )}

      <ul className="meta-ops-list">
        {shown.map((operation) => {
          const meta = STATE_META[operation.state];
          const stamp = operation.finishedAt ?? operation.updatedAt ?? operation.createdAt;
          const when = timeAgo(stamp);
          const session = sessionInfo(operation);
          const took = durationLabel(operation.startedAt, operation.finishedAt);
          const tokens = tokenLabel(operation);
          const resolvedModel =
            operation.resolvedModel && operation.resolvedModel !== operation.requestedModel
              ? operation.resolvedModel
              : null;
          return (
            <li key={operation.operationId} className="meta-op-card" data-state={operation.state}>
              <div className="meta-op-card-top">
                <StatusBadge status={meta.badgeStatus} label={meta.label} />
                <button type="button" className="meta-op-title" onClick={() => void open(operation.operationId)}>
                  {operation.label ?? operation.purpose ?? operation.operationId}
                </button>
                {when && (
                  <time className="meta-op-when" dateTime={stamp}>
                    {when}
                  </time>
                )}
              </div>
              <p className="meta-op-caption">{meta.caption}</p>
              {operation.errorMessage && (
                <p className="meta-op-reason" title={operation.errorMessage}>
                  {operation.state === 'failed' ? 'Error' : 'Interrupted'}: {operation.errorMessage}
                </p>
              )}
              <dl className="meta-op-details">
                {session && (
                  <div className="meta-op-detail">
                    <dt>{session.label}</dt>
                    <dd title={session.id}>{shortId(session.id)}</dd>
                  </div>
                )}
                {took && (
                  <div className="meta-op-detail">
                    <dt>Time taken</dt>
                    <dd>{took}</dd>
                  </div>
                )}
                {resolvedModel && (
                  <div className="meta-op-detail">
                    <dt>Model used</dt>
                    <dd>{resolvedModel}</dd>
                  </div>
                )}
                {tokens && (
                  <div className="meta-op-detail">
                    <dt>Tokens</dt>
                    <dd>{tokens}</dd>
                  </div>
                )}
              </dl>
              <div className="meta-op-meta">
                {credits(operation)}{' · '}{operation.providerId ?? 'Provider unknown'}{' / '}{operation.requestedModel ?? 'Model unknown'}
                {!operation.hasResult && ' · No durable result yet'}
                <button type="button" className="meta-op-open" onClick={() => void open(operation.operationId)}
                  aria-label={`View details of ${operation.label ?? operation.purpose ?? operation.operationId}`}>
                  View details →
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {page.nextCursor !== null && (
        <Button variant="ghost" className="meta-ops-more" disabled={loading} onClick={() => void loadPage(page.nextCursor)}>Load more operations</Button>
      )}
      {detail && (() => {
        const summary = page.items.find((item) => item.operationId === detail.id);
        const operation = detail.operation;
        const meta = operation ? STATE_META[operation.state] : null;
        const took = operation ? durationLabel(operation.startedAt, operation.finishedAt) : '';
        return (
          <Modal title={summary?.label ?? summary?.purpose ?? 'Saved AI operation'} size="lg" onClose={close} className="meta-op-modal">
            <div className="meta-op-detail-body" aria-label="Saved AI operation">
              {!operation && !detail.failed && <p role="status" className="meta-ops-note">Loading saved result…</p>}
              {detail.failed && (
                <div role="alert" className="meta-ops-callout meta-ops-callout-error">
                  Unable to load the saved result.{' '}
                  <Button variant="ghost" onClick={() => void open(detail.id)}><RefreshIcon size={13} /> Retry saved result</Button>
                </div>
              )}
              {operation && meta && <>
                <div className="meta-op-card-top">
                  <StatusBadge status={meta.badgeStatus} label={meta.label} />
                  <span className="meta-op-caption">{meta.caption}</span>
                </div>
                <dl className="meta-op-details">
                  <div className="meta-op-detail"><dt>Outcome</dt><dd>{operation.outcome}</dd></div>
                  <div className="meta-op-detail"><dt>Usage</dt><dd>{credits(operation)}</dd></div>
                  {took && <div className="meta-op-detail"><dt>Time taken</dt><dd>{took}</dd></div>}
                  <div className="meta-op-detail"><dt>Operation</dt><dd title={detail.id}>{shortId(detail.id)}</dd></div>
                </dl>
                <p className="meta-op-meta">Application session: {operation.sessionId ?? 'Unknown'} · Provider session: {operation.providerSessionId ?? 'Unknown'}</p>
                {operation.errorMessage && <p className="meta-op-reason">{operation.errorMessage}</p>}
                <h4 className="meta-op-result-title">Saved result</h4>
                {operation.resultText === null
                  ? <p className="meta-ops-note">No result was durably captured. This does not prove that no effects occurred.</p>
                  : operation.resultText === ''
                    ? <p className="meta-ops-note">The saved result is empty.</p>
                    : <pre className="meta-op-result">{operation.resultText}</pre>}
              </>}
              <div className="meta-op-detail-actions">
                <Button variant="ghost" onClick={close}>Close saved operation</Button>
              </div>
            </div>
          </Modal>
        );
      })()}    </>
  );

  if (embedded) {
    return (
      <section className="settings-section meta-ops" role="region" aria-label="Saved AI operations">
        {body}
      </section>
    );
  }

  return (
    <section className="settings-section meta-ops" aria-label="Saved AI operations">
      <div className="meta-ops-head">
        <div className="meta-ops-heading">
          <h3 className="settings-section-title">Saved AI operations</h3>
          <p className="settings-section-sub">Durable results and interrupted work. Unknown usage is not zero cost.</p>
        </div>
        <Button variant="ghost" className="meta-ops-refresh" disabled={loading} onClick={() => void loadPage(null)}>
          <RefreshIcon size={14} /> Refresh operations
        </Button>
      </div>
      {body}
    </section>
  );
}
