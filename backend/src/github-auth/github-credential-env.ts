/**
 * Builds the environment that lets non-interactive `git` operations against
 * github.com authenticate with a single GitHub token — with no credential
 * prompt. Spawned agent sessions have no usable TTY for Git Credential Manager
 * to prompt on (hence "fatal: Cannot prompt because user interactivity has been
 * disabled"), so we override the github.com credential helper with an inline
 * helper that returns the token from GITHUB_TOKEN. Injecting these into the
 * app's own process env makes every spawned session inherit the same login.
 *
 * Returns an empty object when there is no token, so callers can spread it
 * unconditionally without clobbering anything.
 */
export function buildGithubCredentialEnv(
  token: string | null,
): Record<string, string> {
  if (!token) {
    return {};
  }
  return {
    GITHUB_TOKEN: token,
    GH_TOKEN: token,
    // Never fall back to an interactive prompt; use the injected helper instead.
    GIT_TERMINAL_PROMPT: '0',
    // Override any inherited helper (e.g. Git Credential Manager) for github.com
    // with an inline helper. Entry 0 clears existing helpers; entry 1 supplies
    // the token. Git runs `!`-prefixed helpers via its bundled shell.
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'credential.https://github.com.helper',
    GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: 'credential.https://github.com.helper',
    GIT_CONFIG_VALUE_1:
      '!f() { echo username=x-access-token; echo "password=${GITHUB_TOKEN}"; }; f',
  };
}

/** Which credential a metasession CLI signs in with. */
export type MetaCredentialSource = 'ide-token' | 'provider-default';

/**
 * Everything the IDE injects for GitHub: the token the Copilot CLI reads ahead
 * of its own login, plus the git helper that hands git that token.
 */
const IDE_KEYS = Object.keys(buildGithubCredentialEnv('token'));

/**
 * The environment for a metasession under a credential source. `ide-token`
 * keeps the IDE-injected `gh` token. `provider-default` removes everything the
 * IDE injected (token and git helper) so the CLI falls back to its own sign-in
 * and git behaves as it would without the IDE — restoring any value the user
 * set themselves, so an explicit credential is never dropped. Only the child's
 * copy changes; git in the IDE keeps working.
 */
export function metaCredentialEnv(
  env: Record<string, string>,
  source: MetaCredentialSource,
  userValues: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  if (source === 'ide-token') return env;
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (!IDE_KEYS.includes(key.toUpperCase())) next[key] = value;
  }
  for (const key of IDE_KEYS) {
    const value = userValues[key];
    if (value) next[key] = value;
  }
  return next;
}

/** The user's own values for every variable the IDE injects, captured before it injects any. */
export function userCredentialValues(env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  return Object.fromEntries(IDE_KEYS.map((key) => [key, env[key]]));
}