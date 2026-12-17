import { z } from 'zod';
import { AppError } from '../kernel/error-types.js';
import type { FieldMeta } from './config-schema-describe.js';
import type { SettingsAssistant } from './settings-assistant.js';

export const settingsSearchSchema = z.object({
  query: z.string().trim().min(2).max(500),
  namespaces: z.array(z.string().min(1).max(100)).max(100).optional(),
  ui: z.array(z.object({
    id: z.string().regex(/^ui:[a-z-]+$/).max(100),
    label: z.string().min(1).max(100),
    description: z.string().max(500),
  })).max(40),
});

export interface SettingSearchEntry { id: string; label: string; description: string }

export async function searchSettings(
  input: z.infer<typeof settingsSearchSchema>,
  schema: Record<string, FieldMeta>,
  assistant: SettingsAssistant,
) {
  const catalog: SettingSearchEntry[] = [...input.ui];
  let characters = JSON.stringify(catalog).length;
  let limited = false;
  outer: for (const [namespace, meta] of Object.entries(schema)) {
    if (input.namespaces && !input.namespaces.includes(namespace)) continue;
    for (const [key, field] of Object.entries(meta.fields ?? {})) {
      const description = field.description ?? Object.keys(field.fields ?? {}).join(', ');
      const entry = { id: `${namespace}.${key}`, label: `${namespace} / ${key}`, description: description.slice(0, 500) };
      characters += JSON.stringify(entry).length + 1;
      if (catalog.length >= 1200 || characters > 160_000) { limited = true; break outer; }
      catalog.push(entry);
    }
  }
  if (!catalog.length) return { suggestions: [], limited };
  const answer = await assistant.ask({ namespace: 'settings-search', mode: 'search', question: input.query }, JSON.stringify(catalog));
  let parsed: unknown;
  try {
    if (answer.length > 24_000) throw new Error('oversize');
    parsed = JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
    if (!Array.isArray(parsed)) throw new Error('not an array');
  } catch {
    throw new AppError('unavailable', 'AI search returned an unreadable result. Retry, or browse settings manually.');
  }
  const allowed = new Map(catalog.map((entry) => [entry.id, entry]));
  const seen = new Set<string>();
  const suggestions: Array<SettingSearchEntry & { reason: string }> = [];
  for (const item of parsed as unknown[]) {
    if (!item || typeof item !== 'object' || !('id' in item) || typeof item.id !== 'string'
      || !('reason' in item) || typeof item.reason !== 'string') continue;
    const entry = allowed.get(item.id);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    suggestions.push({ ...entry, reason: item.reason.slice(0, 300) });
    if (suggestions.length === 8) break;
  }
  return { suggestions, limited };
}
