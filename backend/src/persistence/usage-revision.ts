import type { DatabaseSync } from 'node:sqlite';

/**
 * Monotonic counter of writes that can change usage rollups. `null` while a
 * transaction is open: uncommitted rows may still roll back, so callers must not
 * cache what they read then.
 */
export interface UsageRevision {
  current(): number | null;
}

const BUMP_FUNCTION = 'aps_bump_usage_revision';

/**
 * Every table the aggregate rollups read (except MCP observations, which are
 * not cached). Row-level writes from any code path — recording, retention,
 * session deletion, feature moves, migrations — bump the revision.
 */
const TRACKED_TABLES = ['usage.usage_events', 'usage.meta_usage_records', 'usage.retained_usage'];

/**
 * Installs connection-scoped TEMP triggers that call back into JS on each write
 * to the usage tables (and to a session's visibility scope, which gates the
 * workspace total), so cached rollups are invalidated without every writer
 * having to remember to publish an event. Safe because this process owns the
 * only writable connection; read-only worker connections never write.
 */
export function createUsageRevision(db: DatabaseSync): UsageRevision {
  let revision = 0;
  db.function(BUMP_FUNCTION, () => {
    revision += 1;
    return null;
  });
  const triggers: Array<[name: string, event: string, when?: string]> = [];
  for (const table of TRACKED_TABLES) {
    const base = table.split('.')[1]!;
    for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
      triggers.push([`aps_usage_rev_${base}_${op.toLowerCase()}`, `${op} ON ${table}`]);
    }
  }
  triggers.push(
    ['aps_usage_rev_sessions_insert', 'INSERT ON main.sessions'],
    ['aps_usage_rev_sessions_delete', 'DELETE ON main.sessions'],
    ['aps_usage_rev_sessions_scope', 'UPDATE OF scope ON main.sessions', 'OLD.scope IS NOT NEW.scope'],
  );
  for (const [name, event, when] of triggers) {
    db.exec(
      `CREATE TEMP TRIGGER IF NOT EXISTS ${name} AFTER ${event}${when ? ` WHEN ${when}` : ''}
       BEGIN SELECT ${BUMP_FUNCTION}(); END`,
    );
  }
  return {
    current: () => (db.isTransaction ? null : revision),
  };
}
