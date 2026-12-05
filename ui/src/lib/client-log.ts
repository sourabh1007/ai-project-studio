/** Something that went wrong in an IDE window, recorded in the app log. */
export interface ClientLogEntry {
  level: 'error' | 'warn';
  source: 'window' | 'promise' | 'render' | 'api' | 'activity';
  message: string;
  detail?: string;
  stack?: string;
  view?: string;
}

export interface ClientLogReporterDeps {
  send: (entries: (ClientLogEntry & { at: string })[]) => Promise<unknown>;
  now: () => number;
  schedule: (flush: () => void, ms: number) => void;
  /** The same message from the same source is reported once per this window. */
  dedupeMs?: number;
}

export interface ClientLogReporter {
  report(entry: ClientLogEntry): void;
}

const BATCH_MS = 1_000;
const MAX_QUEUED = 20;

/**
 * Batches UI failures and sends them to the backend log, skipping repeats so a
 * render loop cannot flood it. Sending never throws: a log that cannot be
 * delivered must not cause another error.
 */
export function createClientLogReporter(deps: ClientLogReporterDeps): ClientLogReporter {
  const dedupeMs = deps.dedupeMs ?? 30_000;
  const lastSeen = new Map<string, number>();
  let queue: (ClientLogEntry & { at: string })[] = [];
  let scheduled = false;
  const flush = () => {
    scheduled = false;
    const entries = queue;
    queue = [];
    void deps.send(entries).catch(() => undefined);
  };
  return {
    report(entry) {
      const key = `${entry.source}:${entry.message}`;
      const now = deps.now();
      const seen = lastSeen.get(key);
      if (seen !== undefined && now - seen < dedupeMs) return;
      lastSeen.set(key, now);
      if (lastSeen.size > 200) lastSeen.delete(lastSeen.keys().next().value as string);
      if (queue.length >= MAX_QUEUED) return;
      queue.push({ ...entry, at: new Date(now).toISOString() });
      if (!scheduled) {
        scheduled = true;
        deps.schedule(flush, BATCH_MS);
      }
    },
  };
}

let active: ClientLogReporter | null = null;

/** Installs the reporter the app's error hooks use; tests leave it uninstalled. */
export function installClientLogReporter(reporter: ClientLogReporter | null): void {
  active = reporter;
}

export function reportClientError(entry: ClientLogEntry): void {
  active?.report(entry);
}

/** Message and stack of anything thrown. */
export function describeThrown(value: unknown): { message: string; stack?: string } {
  if (value instanceof Error) return { message: `${value.name}: ${value.message}`, ...(value.stack ? { stack: value.stack } : {}) };
  return { message: typeof value === 'string' ? value : JSON.stringify(value) ?? String(value) };
}
