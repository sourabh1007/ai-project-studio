import type { MetaUsageRow } from '../meta/meta-usage-by-service.js';
import type { DatabaseSync } from 'node:sqlite';
import type { MetaOperation, MetaOperationRepo, MetaOperationSummary } from '../meta/meta-operation-contract.js';
import { createMetaUsageRepo } from './meta-usage-repo.js';
import type { MetaUsageCaptureRepo } from '../meta/meta-usage-capture.js';

const fields = [
  'feature_id', 'automation_id', 'origin_session_id', 'provider_id', 'requested_model',
  'resolved_model', 'session_id', 'provider_session_id', 'session_ids_json', 'transport', 'correlation_json', 'prompt_refs_json',
  'state', 'outcome', 'purpose', 'label', 'result_text', 'error_message', 'usage_state',
  'usage_json', 'request_usage_json', 'execution_json', 'created_at', 'updated_at', 'started_at', 'finished_at',
] as const;
const metadata = ['operation_id', ...fields.filter((field) => field !== 'result_text')]
  .map((field) => `operation.${field}`).join(', ');

interface Row {
  execution_json: string | null;
  request_usage_json: string | null;
  prompt_refs_json: string | null;
  correlation_json: string | null;
  operation_id: string;
  feature_id: string;
  automation_id: string | null;
  origin_session_id: string | null;
  provider_id: string | null;
  requested_model: string | null;
  resolved_model: string | null;
  session_id: string | null;
  provider_session_id: string | null;
  session_ids_json: string;
  transport: MetaOperation['transport'];
  state: MetaOperation['state'];
  outcome: MetaOperation['outcome'];
  purpose: string | null;
  label: string | null;
  result_text: string | null;
  error_message: string | null;
  usage_state: MetaOperation['usageState'];
  usage_json: string | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  finished_at: string | null;
}

function mapMetadata(row: Omit<Row, 'result_text'>): Omit<MetaOperation, 'resultText'> {
  return {
    ...(row.execution_json === null ? {} : { execution: JSON.parse(row.execution_json) as MetaOperation['execution'] }),
    ...(row.prompt_refs_json === null ? {} : { promptRefs: JSON.parse(row.prompt_refs_json) as string[] }),
    ...(row.correlation_json === null ? {} : { correlation: JSON.parse(row.correlation_json) as MetaOperation['correlation'] }),
    operationId: row.operation_id, featureId: row.feature_id, automationId: row.automation_id,
    originSessionId: row.origin_session_id, providerId: row.provider_id, requestedModel: row.requested_model,
    resolvedModel: row.resolved_model, sessionId: row.session_id, providerSessionId: row.provider_session_id,
    sessionIds: JSON.parse(row.session_ids_json) as string[], transport: row.transport,
    state: row.state, outcome: row.outcome, purpose: row.purpose, label: row.label,
    errorMessage: row.error_message, usageState: row.usage_state,
    usage: row.usage_json === null ? null : JSON.parse(row.usage_json) as MetaOperation['usage'],
    ...(row.request_usage_json === null ? {} : { requestUsage: JSON.parse(row.request_usage_json) as MetaOperation['usage'] }),
    createdAt: row.created_at, updatedAt: row.updated_at, startedAt: row.started_at, finishedAt: row.finished_at,
  };
}

function values(op: MetaOperation): Array<string | null> {
  return [
    op.featureId, op.automationId, op.originSessionId, op.providerId, op.requestedModel,
    op.resolvedModel, op.sessionId, op.providerSessionId, JSON.stringify(op.sessionIds),
    op.transport, op.correlation ? JSON.stringify(op.correlation) : null,
    op.promptRefs ? JSON.stringify(op.promptRefs) : null, op.state, op.outcome, op.purpose, op.label, op.resultText,
    op.errorMessage, op.usageState, op.usage === null ? null : JSON.stringify(op.usage),
    op.requestUsage == null ? null : JSON.stringify(op.requestUsage),
    op.execution === undefined ? null : JSON.stringify(op.execution),
    op.createdAt, op.updatedAt, op.startedAt, op.finishedAt,
  ];
}

function pageLimit(limit: number): void {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('Invalid meta operation page limit');
}

/** Operation rows for usage-by-service aggregation (meta/meta-usage-by-service.ts). */
export interface MetaUsageSource {
  /** Operations created at or after `fromIso`, newest first, capped at `limit`. */
  usageRowsSince(fromIso: string, limit: number): MetaUsageRow[];
}

export function createMetaOperationRepo(db: DatabaseSync): MetaOperationRepo & MetaUsageCaptureRepo & MetaUsageSource {
  const usage = createMetaUsageRepo(db);
  const insert = db.prepare(`INSERT INTO meta_operations(operation_id, ${fields.join(',')})
    VALUES (${['operation_id', ...fields].map(() => '?').join(',')})`);
  const update = db.prepare(`UPDATE meta_operations SET ${fields.map((field) => `${field}=?`).join(',')}
    WHERE operation_id = ? AND state IN ('pending','running')`);
  const get = db.prepare('SELECT * FROM meta_operations WHERE operation_id = ?');
  const getSummary = db.prepare(`SELECT ${metadata}, operation.result_text IS NOT NULL AS has_result
    FROM meta_operations AS operation WHERE operation_id = ?`);
  const deleteFeature = db.prepare('DELETE FROM meta_operations WHERE feature_id = ?');
  const deleteAutomation = db.prepare('DELETE FROM meta_operations WHERE automation_id = ?');
  const deleteSession = db.prepare(`DELETE FROM meta_operations WHERE operation_id IN (
    SELECT operation_id FROM meta_operation_sessions WHERE session_id = ?)`);
  const deleteIdentities = db.prepare('DELETE FROM meta_operation_sessions WHERE operation_id = ?');
  const insertIdentity = db.prepare('INSERT INTO meta_operation_sessions (session_id, operation_id) VALUES (?, ?)');
  const replaceIdentities = (operation: MetaOperation): void => {
    deleteIdentities.run(operation.operationId);
    for (const sessionId of new Set([operation.originSessionId, operation.sessionId, ...operation.sessionIds])) {
      if (sessionId !== null) insertIdentity.run(sessionId, operation.operationId);
    }
  };
  const write = <T>(run: () => T): T => {
    if (db.isTransaction) throw new Error('Meta operation persistence requires an independent durable commit');
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  const updateRow = (operation: MetaOperation): boolean => {
    const existing = get.get(operation.operationId) as unknown as Row | undefined;
    const captured = existing?.usage_json ? JSON.parse(existing.usage_json) as MetaOperation['usage'] : null;
    if (captured?.nanoAiu != null && operation.usage?.nanoAiu == null) {
      operation = { ...operation, usage: captured, usageState: 'recorded' };
    }
    if (Number(update.run(...values(operation), operation.operationId).changes) !== 1) return false;
    replaceIdentities(operation);
    return true;
  };

  return {
    getSummary(operationId) {
      const row = getSummary.get(operationId) as unknown as (Omit<Row, 'result_text'> & { has_result: number }) | undefined;
      return row ? { ...mapMetadata(row), hasResult: row.has_result === 1 } : null;
    },
    refreshUsage(operationId, snapshot, capturedAt) {
      return write(() => {
        const row = getSummary.get(operationId) as unknown as Omit<Row, 'result_text'> | undefined;
        if (!row || row.usage_json === JSON.stringify(snapshot)) return false;
        db.prepare(`UPDATE meta_operations SET usage_json = ?, usage_state = 'recorded'
          WHERE operation_id = ?`).run(JSON.stringify(snapshot), operationId);
        if (row.transport === 'warm-acp' && row.session_id && row.provider_id && row.requested_model) {
          usage.save({
            sessionId: row.session_id, featureId: row.feature_id, providerId: row.provider_id,
            requestedModel: row.requested_model, resolvedModel: row.resolved_model,
            transport: 'warm-acp', providerSessionId: row.provider_session_id,
            purpose: row.purpose, label: row.label, ...snapshot,
            capturedAt: usage.get(row.session_id)?.capturedAt ?? row.finished_at ?? row.started_at ?? capturedAt,
          });
        }
        return true;
      });
    },
    create(operation) {
      write(() => {
        insert.run(operation.operationId, ...values(operation));
        replaceIdentities(operation);
      });
    },
    get(operationId) {
      const row = get.get(operationId) as unknown as Row | undefined;
      return row ? { ...mapMetadata(row), resultText: row.result_text } : null;
    },
    update(operation) { return write(() => updateRow(operation)); },
    complete(operation, warmUsage) {
      return write(() => {
        if (operation.state !== 'completed' || operation.resultText === null) {
          throw new Error('Meta operation completion requires the full result');
        }
        if (!updateRow(operation)) return false;
        if (warmUsage) {
          const saved = get.get(operation.operationId) as unknown as Row;
          const snapshot = saved.usage_json ? JSON.parse(saved.usage_json) as NonNullable<MetaOperation['usage']> : {};
          usage.save({ ...warmUsage, ...snapshot });
        }
        return true;
      });
    },
    listUnfinishedPage(afterOperationId, limit) {
      pageLimit(limit);
      const rows = db.prepare(`SELECT * FROM meta_operations WHERE state IN ('pending','running')
        ${afterOperationId === null ? '' : 'AND operation_id > ?'}
        ORDER BY operation_id LIMIT ?`).all(
        ...(afterOperationId === null ? [limit + 1] : [afterOperationId, limit + 1]),
      ) as unknown as Row[];
      const items = rows.slice(0, limit).map((row) => ({ ...mapMetadata(row), resultText: row.result_text }));
      return { items, nextCursor: rows.length > limit ? items[items.length - 1].operationId : null };
    },
    listPage(filter, afterOperationId, limit) {
      pageLimit(limit);
      const clauses: string[] = [];
      const args: Array<string | number> = [];
      let from = 'meta_operations AS operation';
      let key = 'operation.operation_id';
      if (filter.excludeProviderId !== undefined) { clauses.push('(operation.provider_id IS NULL OR operation.provider_id <> ?)'); args.push(filter.excludeProviderId); }
      if (filter.featureId !== undefined) { clauses.push('operation.feature_id = ?'); args.push(filter.featureId); }
      if (filter.runId !== undefined) { clauses.push("json_extract(operation.correlation_json, '$.runId') = ?"); args.push(filter.runId); }
      if (filter.agentId !== undefined) { clauses.push("json_extract(operation.correlation_json, '$.agentId') = ?"); args.push(filter.agentId); }
      if (filter.from !== undefined) { clauses.push('operation.created_at >= ?'); args.push(filter.from); }
      if (filter.to !== undefined) { clauses.push('operation.created_at < ?'); args.push(filter.to); }
      if (filter.automationId !== undefined) { clauses.push('operation.automation_id = ?'); args.push(filter.automationId); }
      if (filter.sessionId !== undefined) {
        from = `meta_operation_sessions AS identity CROSS JOIN meta_operations AS operation
          ON operation.operation_id = identity.operation_id`;
        key = 'identity.operation_id';
        clauses.push('identity.session_id = ?');
        args.push(filter.sessionId);
      }
      if (afterOperationId !== null) { clauses.push(`${key} > ?`); args.push(afterOperationId); }
      const rows = db.prepare(`SELECT ${metadata}, operation.result_text IS NOT NULL AS has_result FROM ${from}
        ${clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`}
        ORDER BY ${key} LIMIT ?`).all(...args, limit + 1) as unknown as Array<Omit<Row, 'result_text'> & { has_result: number }>;
      const items: MetaOperationSummary[] = rows.slice(0, limit).map((row) => ({
        ...mapMetadata(row), hasResult: row.has_result === 1,
      }));
      return { items, nextCursor: rows.length > limit ? items[items.length - 1].operationId : null };
    },
    deleteByFeature(featureId) { deleteFeature.run(featureId); },
    deleteBySession(sessionId) { deleteSession.run(sessionId); },
    deleteByAutomation(automationId) { deleteAutomation.run(automationId); },
    usageRowsSince(fromIso, limit) {
      const rows = db.prepare(`SELECT purpose, label, json_extract(correlation_json, '$.agentId') AS agent_id,
          state, transport, usage_json, started_at, finished_at FROM meta_operations
          WHERE created_at >= ? ORDER BY created_at DESC LIMIT ?`).all(fromIso, limit) as unknown as Array<{
        purpose: string | null; label: string | null; agent_id: string | null; state: MetaUsageRow['state'];
        transport: MetaUsageRow['transport']; usage_json: string | null; started_at: string | null; finished_at: string | null;
      }>;
      return rows.map((row) => {
        const used = row.usage_json ? JSON.parse(row.usage_json) as { inputTokens?: number; outputTokens?: number; credits?: number } : {};
        return {
          purpose: row.purpose, label: row.label, agentId: row.agent_id, state: row.state, transport: row.transport,
          inputTokens: used.inputTokens ?? 0, outputTokens: used.outputTokens ?? 0, credits: used.credits ?? 0,
          startedAt: row.started_at, finishedAt: row.finished_at,
        };
      });
    },
  };
}
