import { GITHUB_LOGIN_PATTERN, type GhRunner } from './github-auth-service.js';
import type { GhLoginRunner } from './github-device-auth.js';
import type { CredentialRead } from '../kernel/credential-read.js';

const STORAGE_ERROR = 'GitHub authorization completed, but GitHub CLI could not activate the saved account in the Windows credential store. Update GitHub CLI and retry. This credential-store error is not a measurement of available RAM. Other saved accounts were not removed.';

export function createGithubLogin(deps: {
  login: GhLoginRunner;
  identify: (token: string) => Promise<string | null>;
  readToken: (login?: string) => Promise<CredentialRead>;
  run: GhRunner;
}): GhLoginRunner {
  return async (token) => {
    const result = await deps.login(token);
    if (result.code === 0 || !/failed to move active token in keyring/i.test(result.stderr)) return result;

    let previous: string | null = null;
    let changed = false;
    try {
      const current = await deps.run(['config', 'get', '--host', 'github.com', 'user']);
      if (current.code !== 0 || !GITHUB_LOGIN_PATTERN.test(current.stdout.trim())) return { code: 1, stderr: STORAGE_ERROR };
      previous = current.stdout.trim();
      const login = await deps.identify(token);
      if (!login || !GITHUB_LOGIN_PATTERN.test(login)) return { code: 1, stderr: STORAGE_ERROR };
      const saved = await deps.readToken(login);
      if (saved.state !== 'ready' || saved.token !== token) return { code: 1, stderr: STORAGE_ERROR };

      // gh saved the per-user keyring entry before failing to copy it to its
      // legacy active slot. Repair metadata only; never export tokens to YAML.
      changed = true;
      const selected = await deps.run(['config', 'set', '--host', 'github.com', 'user', login]);
      if (selected.code === 0) {
        const active = await deps.readToken();
        if (active.state === 'ready' && active.token === token) return { code: 0, stderr: '' };
      }
    } catch {
      // Keep native/network exceptions and any credential-bearing output private.
    }

    if (changed) {
      try {
        const restored = await deps.run(['config', 'set', '--host', 'github.com', 'user', previous!]);
        if (restored.code !== 0) throw new Error('restore failed');
      } catch {
        return { code: 1, stderr: `${STORAGE_ERROR} The previous default selection could not be restored; check Accounts before continuing.` };
      }
    }
    return { code: 1, stderr: STORAGE_ERROR };
  };
}
