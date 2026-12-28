import { GITHUB_LOGIN_PATTERN, type GhRunner } from './github-auth-service.js';
import type { GhLoginRunner } from './github-device-auth.js';
import type { CredentialRead } from '../kernel/credential-read.js';

const KEYRING_FAILURE = /failed to move active token in keyring:?\s*([^\r\n]*)/i;
const BASE_ERROR = 'GitHub authorization completed, but GitHub CLI could not make this account active in the OS credential store. Other saved accounts were not removed.';
const RETRY_DELAY_MS = 750;

/** gh's own reason (e.g. the Windows CredWrite error), with anything token-like removed. */
function storageError(stderr: string): string {
  const reason = KEYRING_FAILURE.exec(stderr)?.[1]
    ?.replace(/\b(gh[opsur]_|github_pat_)\w+/g, '[redacted]')
    .trim()
    .slice(0, 200);
  return reason ? `${BASE_ERROR} Credential store reported: ${reason}` : BASE_ERROR;
}

export function createGithubLogin(deps: {
  login: GhLoginRunner;
  identify: (token: string) => Promise<string | null>;
  readToken: (login?: string) => Promise<CredentialRead>;
  run: GhRunner;
  sleep?: (ms: number) => Promise<void>;
}): GhLoginRunner {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  return async (token) => {
    let result = await deps.login(token);
    if (result.code === 0 || !KEYRING_FAILURE.test(result.stderr)) return result;
    // gh rolls the keyring back on this failure; a brief retry clears transient
    // contention with concurrent `gh auth` reads during sign-in.
    await sleep(RETRY_DELAY_MS);
    result = await deps.login(token);
    if (result.code === 0 || !KEYRING_FAILURE.test(result.stderr)) return result;
    const STORAGE_ERROR = storageError(result.stderr);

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
