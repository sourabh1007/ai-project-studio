import { constants, setPriority as osSetPriority } from 'node:os';

/**
 * Runs a headless CLI below normal CPU priority so a burst of AI work (warm
 * workers, cold runs and the MCP servers they start, which inherit the
 * priority class on Windows) cannot starve the UI, the API thread or
 * interactive terminals. Interactive terminals are not lowered. Best effort:
 * a process that already exited or a platform that refuses is left as is.
 */
export function lowerProcessPriority(
  pid: number | undefined,
  setPriority: (pid: number, priority: number) => void = osSetPriority,
): void {
  if (typeof pid !== 'number') return;
  try {
    setPriority(pid, constants.priority.PRIORITY_BELOW_NORMAL);
  } catch { /* the process may already be gone */ }
}
