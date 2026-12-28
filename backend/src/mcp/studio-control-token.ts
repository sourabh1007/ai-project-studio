const TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface StudioControlTokenDeps {
  read: () => string | null;
  write: (token: string) => void;
  generate: () => string;
  warn: (message: string) => void;
}

/**
 * The Studio control token is stable across app launches. CLIs outside the app
 * cache `mcp-config.json` when they start; a per-launch token made every Studio
 * MCP server they spawned after an app restart fail its host check (HTTP 400)
 * on the same loopback port. The token file is user-private, like the MCP
 * registration that already carries the token.
 */
export function loadStudioControlToken(deps: StudioControlTokenDeps): string {
  try {
    const existing = deps.read()?.trim();
    if (existing && TOKEN_PATTERN.test(existing)) return existing;
  } catch {
    // Unreadable token file: replace it below.
  }
  const token = deps.generate();
  try {
    deps.write(token);
  } catch {
    deps.warn('Studio control token could not be saved; external CLI sessions must restart after each app launch to use Studio MCP tools.');
  }
  return token;
}
