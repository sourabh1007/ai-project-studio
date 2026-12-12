import { ConflictError } from '../kernel/error-types.js';
import type { PtyProcess, PtySpawner } from './pty-contract.js';

export type TerminalPermission = 'standard' | 'administrator';

export interface TerminalPermissionStatus {
  mode: TerminalPermission;
  supported: boolean;
  reason: string | null;
  switching: boolean;
  needsConsent: boolean;
}

export interface ElevatedTerminalLease extends PtySpawner {
  readonly alive: boolean;
  dispose(): void;
}

export interface TerminalElevation {
  supported: boolean;
  reason: string | null;
  prepare(signal: AbortSignal): Promise<ElevatedTerminalLease>;
}

export interface TerminalPermissions {
  status(sessionId: string): TerminalPermissionStatus;
  switch(sessionId: string, mode: TerminalPermission, signal?: AbortSignal): Promise<TerminalPermissionStatus>;
  dispose(): void;
}

export function createTerminalPermissions(deps: {
  standard: PtySpawner;
  elevation: TerminalElevation;
  restart: (sessionId: string) => Promise<void>;
}): TerminalPermissions & PtySpawner {
  const selected = new Map<string, ElevatedTerminalLease>();
  const switching = new Map<string, AbortController>();
  let disposed = false;
  const status = (id: string): TerminalPermissionStatus => ({
    mode: selected.has(id) ? 'administrator' : 'standard',
    supported: deps.elevation.supported,
    reason: deps.elevation.reason,
    switching: switching.has(id),
    needsConsent: selected.has(id) && !selected.get(id)!.alive,
  });
  return {
    status,
    spawn(request): PtyProcess {
      if (disposed) throw new ConflictError('Terminal permissions are shutting down.');
      const elevated = request.sessionId === undefined ? undefined : selected.get(request.sessionId);
      if (elevated && !elevated.alive) {
        throw new ConflictError('Administrator permission expired. Request administrator permission again explicitly.');
      }
      return (elevated ?? deps.standard).spawn(request);
    },
    async switch(id, mode, signal) {
      if (disposed) throw new ConflictError('Terminal permissions are shutting down.');
      if (!deps.elevation.supported) {
        throw new ConflictError(deps.elevation.reason ?? 'Session elevation is unavailable.');
      }
      if (switching.has(id)) throw new ConflictError('A permission switch is already in progress for this session.');
      const previous = selected.get(id);
      if (mode === 'standard' && !previous) return status(id);
      if (mode === 'administrator' && previous?.alive) return status(id);
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) controller.abort();
      switching.set(id, controller);
      let prepared: ElevatedTerminalLease | undefined;
      try {
        controller.signal.throwIfAborted();
        if (mode === 'administrator') prepared = await deps.elevation.prepare(controller.signal);
        controller.signal.throwIfAborted();
        if (prepared) selected.set(id, prepared);
        else selected.delete(id);
        try {
          await deps.restart(id);
        } catch (error) {
          if (previous) selected.set(id, previous);
          else selected.delete(id);
          throw error;
        }
        previous?.dispose();
        prepared = undefined;
      } finally {
        prepared?.dispose();
        switching.delete(id);
        signal?.removeEventListener('abort', abort);
      }
      return status(id);
    },
    dispose() {
      disposed = true;
      for (const controller of switching.values()) controller.abort();
      for (const lease of selected.values()) lease.dispose();
      selected.clear();
    },
  };
}
