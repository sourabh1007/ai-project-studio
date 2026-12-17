/**
 * Classifies why a metasession turn or boot failed, so recovery can react to
 * the cause (a credential problem needs a different remedy than a crashed
 * process) and the UI can show one readable line instead of CLI stderr noise.
 */

export type MetaFailureKind = 'auth' | 'access' | 'quota' | 'model' | 'network' | 'timeout' | 'process' | 'unknown';

export interface MetaFailure {
  kind: MetaFailureKind;
  /** The meaningful error line, without CLI banners and housekeeping noise. */
  summary: string;
}

/** Lines CLIs print around a failure that say nothing about it. */
const NOISE = [
  /^🤖/u,
  /^📁/u,
  /^Agency \d/i,
  /^Log directory:/i,
  /^Failed to reclaim scratch directory/i,
  /^\(\+\d+ more line\(s\)\)$/i,
  /^\s*$/,
];

const RULES: Array<[MetaFailureKind, RegExp]> = [
  // Credentials the CLI could not use: sign-in or a different credential fixes it.
  ['auth', /\b401\b|unauthori[sz]ed|token authentication failed|bad credentials|authentication (?:required|failed)|not (?:logged|signed) in|(?:log|sign) ?in (?:required|again|first)|please (?:log|sign) ?in|invalid (?:github |oauth |access )?token|invalid (?:x-)?api[ -]?key|token (?:has )?expired|no (?:valid )?(?:github )?(?:token|credentials) (?:found|available)/i],
  // Signed in, but the account may not use Copilot (policy or entitlement).
  ['access', /\b403\b|forbidden|not (?:authorized|entitled|enabled) (?:to|for)|copilot (?:is )?not enabled|access (?:to copilot )?(?:is )?denied for|no (?:active )?copilot (?:subscription|access|seat)/i],
  ['quota', /\b429\b|rate.?limit|quota|premium requests?|usage limit|too many requests/i],
  ['model', /model\b.{0,40}\b(?:not (?:available|supported|found|allowed)|unavailable|unsupported|invalid|disabled)|unknown model|unsupported model/i],
  // The service was unreachable: a retry after connectivity returns fixes it.
  ['network', /ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|getaddrinfo|connect ETIMEDOUT|socket hang up|network (?:error|is unreachable)|fetch failed|could not resolve host/i],
  ['timeout', /timed? ?out|deadline exceeded|ETIMEDOUT/i],
  ['process', /exited|ENOENT|EPIPE|spawn|process (?:broke|crashed|died)|could not start|failed to start/i],
];

/** The first meaningful line of a failure message, capped for display. */
export function metaFailureSummary(text: string): string {
  const parts = text
    .split(/\r?\n|\s\|\s/)
    // A CLI banner can be glued onto the error line after a colon.
    .map((part) => part.replace(/:\s*(?:🤖|📁).*$/u, '').trim())
    .filter((part) => !NOISE.some((pattern) => pattern.test(part)));
  const line = parts[0] ?? text.trim();
  return line.length > 300 ? `${line.slice(0, 299)}…` : line;
}

export function classifyMetaFailure(text: string): MetaFailure {
  const summary = metaFailureSummary(text);
  const kind = RULES.find(([, pattern]) => pattern.test(text))?.[0] ?? 'unknown';
  return { kind, summary };
}

/** Failures a different credential or a sign-in can fix. */
export function isCredentialFailure(kind: MetaFailureKind): boolean {
  return kind === 'auth' || kind === 'access';
}
