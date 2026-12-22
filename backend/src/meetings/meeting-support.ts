import type { MeetingAvailability, MeetingIdentity, ProbeResult } from './meetings-contract.js';

/** The JSON object in a tool reply that wraps it in a status line and trailing correlation ids. */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch { return null; }
}

/** The first balanced, parseable JSON array in free text (AI answers may add prose or fences). */
export function extractJsonArray(text: string): unknown[] | null {
  for (let start = text.indexOf('['); start >= 0; start = text.indexOf('[', start + 1)) {
    let depth = 0;
    let quoted = false;
    for (let index = start; index < text.length; index++) {
      const char = text[index];
      if (quoted) {
        if (char === '\\') index++;
        else if (char === '"') quoted = false;
        continue;
      }
      if (char === '"') quoted = true;
      else if (char === '[') depth++;
      else if (char === ']' && --depth === 0) {
        try {
          return JSON.parse(text.slice(start, index + 1)) as unknown[];
        } catch { /* try the next candidate */ }
        break;
      }
    }
  }
  return null;
}

/** Graph permission and lookup failures mean "not available", never a failed pass. */
export function classifyFailure(text: string): ProbeResult {
  if (/forbidden|\b403\b|access denied|does not have access/i.test(text)) return 'forbidden';
  if (/not ?found|\b404\b/i.test(text)) return 'not-found';
  if (/bad ?request|\b400\b/i.test(text)) return 'unavailable';
  return 'error';
}

const normalize = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const tokens = (value: string) => normalize(value).split(' ').filter(Boolean).sort().join(' ');

/** Case-insensitive name or address match; "Last, First" matches "First Last". */
export function isMe(identity: MeetingIdentity, name: string | null | undefined, address?: string | null): boolean {
  const addresses = [identity.mail, identity.upn].filter(Boolean).map((value) => value!.toLowerCase());
  if (address && addresses.includes(address.trim().toLowerCase())) return true;
  if (!name || !normalize(name)) return false;
  return tokens(name) === tokens(identity.displayName);
}

/** Lowercased word set similarity in [0, 1]. */
export function similarity(left: string, right: string): number {
  const a = new Set(normalize(left).split(' ').filter(Boolean));
  const b = new Set(normalize(right).split(' ').filter(Boolean));
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  return shared / (a.size + b.size - shared);
}

function offsetMs(at: number, timeZone: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(at)).map((part) => [part.type, part.value]));
  return Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!) - Math.floor(at / 1000) * 1000;
}

/** A wall-clock date-time in an IANA zone as a UTC instant (ms); null when unparseable. */
export function zonedToUtc(dateTime: string, timeZone: string | null | undefined): number | null {
  const explicit = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(dateTime.trim());
  const base = Date.parse(explicit ? dateTime : `${dateTime.trim()}Z`);
  if (!Number.isFinite(base)) return null;
  if (explicit || !timeZone || /^(?:utc|etc\/utc|gmt|z)$/i.test(timeZone)) return base;
  try {
    const first = base - offsetMs(base, timeZone);
    return base - offsetMs(first, timeZone);
  } catch { return null; }
}

/** The YYYY-MM-DD calendar day of an instant in a time zone. */
export function localDay(at: string | number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(at));
}

/** Instant (ms) at local midnight of a YYYY-MM-DD day. */
export function dayStart(day: string, timeZone: string): number {
  return zonedToUtc(`${day}T00:00:00`, timeZone)!;
}

/** Bounded, single-line text from untrusted sources; markdown citation links keep only their text. */
export function clean(value: unknown, max = 300): string {
  return typeof value === 'string'
    ? value.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

/** Up to `max` distinct non-empty strings; objects contribute their text/title field. */
export function cleanList(value: unknown, max = 8): string[] {
  if (!Array.isArray(value)) return [];
  const items = value.map((item) => clean(item && typeof item === 'object'
    ? (item as Record<string, unknown>).text ?? (item as Record<string, unknown>).title : item)).filter(Boolean);
  return [...new Set(items)].slice(0, max);
}

export function meetingAvailability(input: {
  eligible: boolean; executable: string | null; mcpEnabled: boolean; policy: string;
}): MeetingAvailability {
  if (!input.eligible) {
    return { available: false, reason: 'Meeting tracking uses the Agency CLI, which is available only to Microsoft employees on the corporate network.' };
  }
  if (!input.executable || /\.(?:cmd|bat)$/i.test(input.executable)) {
    return { available: false, reason: 'Install and sign in to the Agency CLI to read your Teams meetings.' };
  }
  if (!input.mcpEnabled) return { available: false, reason: 'MCP servers are turned off (mcp.enabled).' };
  if (input.policy !== 'native') {
    return { available: false, reason: 'Agency MCP servers are isolated for automated work (mcp.headlessPolicies.agency). Set it to native to read meetings.' };
  }
  return { available: true, reason: null };
}
