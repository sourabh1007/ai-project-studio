import type { PaletteCommand } from '../components/command-palette.js';
import { desktopBridge, type DesktopBridge } from './desktop-bridge.js';

/**
 * Asks the desktop shell to end every process the app started and relaunch.
 * The main process shows its own native confirmation; resolves false when the
 * user cancels, the bridge is absent or the request fails.
 */
export async function requestForceRestart(bridge: DesktopBridge | undefined = desktopBridge()): Promise<boolean> {
  try {
    return (await bridge?.forceRestart?.()) === true;
  } catch {
    return false;
  }
}

/** The palette's force-restart command, only inside a shell that supports it. */
export function forceRestartCommands(bridge: DesktopBridge | undefined = desktopBridge()): PaletteCommand[] {
  if (typeof bridge?.forceRestart !== 'function') return [];
  return [{
    id: 'force-restart',
    title: 'Force Restart App',
    section: 'Help',
    keywords: ['restart', 'hung', 'frozen', 'kill', 'processes', 'recover', 'stuck'],
    run: () => void requestForceRestart(bridge),
  }];
}
