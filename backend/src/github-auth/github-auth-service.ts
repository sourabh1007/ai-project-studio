import { credentialFromRead, type CredentialRead } from '../kernel/credential-read.js';
import { AppError } from '../kernel/error-types.js';

/**
 * Thin, testable wrapper over the GitHub CLI (`gh`) auth commands. The IDE
 * reads saved accounts from the native keyring. Explicit account token reads
 * never change gh's active account. Process execution is injected; the real
 * runner is wired in main.ts.
 */

export interface GhCommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type GhRunner = (args: string[]) => Promise<GhCommandResult>;

export interface GithubAuthStatus {
  authenticated: boolean;
  login: string | null;
}

export interface GithubAccount {
  login: string;
  active: boolean;
}

export const GITHUB_LOGIN_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/;

export interface GithubAuth {
  /**
   * Whether `gh` reports an authenticated account, and its login name. A
   * transient GitHub outage that fails token *validation* still counts as
   * signed in when a credential is stored locally, so a blip does not demand a
   * pointless re-sign-in.
   */
  status(): Promise<GithubAuthStatus>;
  accounts(): Promise<GithubAccount[]>;
  /** The current GitHub token, or null when unavailable / not logged in. */
  token(login?: string): Promise<string | null>;
  readToken(login?: string): Promise<CredentialRead>;
  /**
   * Removes only the named account, or the active account when omitted.
   * Other saved accounts remain signed in.
   */
  signOut(login?: string): Promise<GithubAuthStatus>;
}

/**
 * Extracts the logged-in account name from `gh auth status` output, e.g.
 * "✓ Logged in to github.com account sourabh1007 (keyring)" → "sourabh1007".
 */
export function parseGhLogin(output: string): string | null {
  const match = output.match(/account\s+(\S+)/i);
  return match ? match[1] : null;
}

/** Builds the GitHub auth facade from an injected `gh` command runner. */
export function createGithubAuth(deps: { run: GhRunner }): GithubAuth {
  return {
    async status() {
      const res = await deps.run(['auth', 'status', '--hostname', 'github.com', '--active']);
      if (res.code === 0) {
        return {
          authenticated: true,
          login: parseGhLogin(`${res.stdout}\n${res.stderr}`),
        };
      }
      // `gh auth status` validates the token against GitHub, so a transient
      // outage (a 5xx / "could not validate the token" while GitHub is briefly
      // unavailable) makes it exit non-zero even though a usable credential is
      // stored locally. Falling straight to "sign in required" then wrongly
      // nags the user to re-authenticate — and the device-flow they start hits
      // the same down servers and appears to hang. So on failure, fall back to
      // the stored token (read from the keyring without a network round-trip):
      // if one exists we still hold a credential, so report signed in rather
      // than stranding the user during a blip.
      if (credentialFromRead(await this.readToken())) {
        return {
          authenticated: true,
          login: parseGhLogin(`${res.stdout}\n${res.stderr}`),
        };
      }
      return { authenticated: false, login: null };
    },
    async accounts() {
      const res = await deps.run(['auth', 'status', '--hostname', 'github.com', '--json', 'hosts']);
      const unavailable = () => new AppError('unavailable', 'Saved GitHub accounts could not be checked. Retry or update GitHub CLI.');
      if (res.code !== 0) throw unavailable();
      let parsed: { hosts?: Record<string, unknown> } | null;
      try {
        parsed = JSON.parse(res.stdout) as typeof parsed;
      } catch {
        throw unavailable();
      }
      if (!parsed || !parsed.hosts || typeof parsed.hosts !== 'object' || Array.isArray(parsed.hosts)) throw unavailable();
      const entries = parsed.hosts['github.com'];
      if (entries === undefined) return [];
      if (!Array.isArray(entries)) throw unavailable();
      const accounts: GithubAccount[] = [];
      const seen = new Set<string>();
      for (const entry of entries) {
        if (!entry || typeof entry.login !== 'string' || !GITHUB_LOGIN_PATTERN.test(entry.login)
          || typeof entry.active !== 'boolean') throw unavailable();
        const key = entry.login.toLowerCase();
        if (!seen.has(key)) {
          accounts.push({ login: entry.login, active: entry.active });
          seen.add(key);
        }
      }
      return accounts;
    },
    async token(login) {
      const read = await this.readToken(login);
      return read.state === 'ready' ? read.token : null;
    },
    async readToken(login) {
      const res = await deps.run(['auth', 'token', '--hostname', 'github.com', ...(login ? ['--user', login] : [])]);
      const token = res.stdout.trim();
      if (res.code === 0) return token ? { state: 'ready', token } : { state: 'signed-out' };
      return /\bno oauth token found\b|\bnot logged (?:in|into)\b/i.test(res.stderr)
        ? { state: 'signed-out' } : { state: 'unavailable' };
    },
    async signOut(login) {
      const account = login ?? (await this.status()).login;
      if (!account) return this.status();
      const res = await deps.run(['auth', 'logout', '--hostname', 'github.com', '--user', account]);
      if (res.code !== 0) {
        throw new AppError('unavailable', 'GitHub sign-out did not complete. Retry signing out of the selected account.');
      }
      return this.status();
    },
  };
}
