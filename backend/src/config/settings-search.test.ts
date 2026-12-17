import { describe, expect, it, vi } from 'vitest';
import { searchSettings, settingsSearchSchema } from './settings-search.js';
import type { FieldMeta } from './config-schema-describe.js';

const schema: Record<string, FieldMeta> = {
  meta: { kind: 'object', fields: {
    size: { kind: 'number', description: 'Parallel workers' },
    nested: { kind: 'object', fields: { command: { kind: 'string' } } },
    flag: { kind: 'boolean' },
  } },
  scalar: { kind: 'string' },
};
const input = { query: 'use less memory', ui: [{ id: 'ui:appearance', label: 'Appearance', description: 'Theme' }] };

describe('settings search', () => {
  it('grounds semantic search in metadata, scopes namespaces, validates IDs and removes duplicates', async () => {
    const ask = vi.fn().mockResolvedValue('```json\n' + JSON.stringify([
      null, 2, {}, { id: 2 }, { id: 'meta.size' }, { id: 'meta.size', reason: false },
      { id: 'invented', reason: 'unsafe' }, { id: 'excluded.secret', reason: 'out of scope' },
      { id: 'meta.size', reason: 'Fewer workers reduce memory.' },
      { id: 'meta.size', reason: 'duplicate' }, { id: 'ui:appearance', reason: 'A'.repeat(400) },
    ]) + '\n```');
    const result = await searchSettings({ ...input, namespaces: ['meta'] }, {
      ...schema, excluded: { kind: 'object', fields: { secret: { kind: 'string', default: 'NEVER-SEND-THIS' } } },
    }, { ask });
    expect(result.suggestions.map((entry) => entry.id)).toEqual(['meta.size', 'ui:appearance']);
    expect(result.suggestions[1].reason).toHaveLength(300);
    expect(ask.mock.calls[0][0]).toEqual({ namespace: 'settings-search', mode: 'search', question: input.query });
    expect(ask.mock.calls[0][1]).toContain('command');
    expect(ask.mock.calls[0][1]).not.toContain('excluded');
    expect(ask.mock.calls[0][1]).not.toContain('NEVER-SEND-THIS');
    expect(result.limited).toBe(false);
  });
  it('handles empty scope without spending an AI turn and supports namespaces without fields', async () => {
    const ask = vi.fn();
    expect(await searchSettings({ query: 'none', ui: [], namespaces: [] }, schema, { ask }))
      .toEqual({ suggestions: [], limited: false });
    expect(await searchSettings({ query: 'none', ui: [] }, { scalar: schema.scalar }, { ask }))
      .toEqual({ suggestions: [], limited: false });
    expect(ask).not.toHaveBeenCalled();
  });
  it.each(['not json', '{}', 'x'.repeat(24_001)])('rejects malformed or oversized responses', async (response) => {
    await expect(searchSettings(input, schema, { ask: async () => response })).rejects.toThrow('unreadable result');
  });
  it.each([false, true])('bounds catalog entries and characters (large descriptions: %s)', async (large) => {
    const fields = Object.fromEntries(Array.from({ length: 1300 }, (_, i) =>
      [`key${i}`, { kind: 'string' as const, description: large ? 'x'.repeat(600) : '' }]));
    const ask = vi.fn().mockResolvedValue('[]');
    const result = await searchSettings(input, { module: { kind: 'object', fields } }, { ask });
    expect(result.limited).toBe(true);
    expect(ask.mock.calls[0][1].length).toBeLessThan(160_001);
    expect(JSON.parse(ask.mock.calls[0][1]).length).toBeLessThanOrEqual(1200);
  });
  it('caps ranked suggestions and propagates provider errors', async () => {
    const fields = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`n${i}`, { kind: 'number' as const }]));
    const answer = JSON.stringify(Object.keys(fields).map((key) => ({ id: `m.${key}`, reason: 'Related' })));
    expect((await searchSettings(input, { m: { kind: 'object', fields } }, { ask: async () => answer })).suggestions).toHaveLength(8);
    await expect(searchSettings(input, schema, { ask: async () => { throw new Error('offline'); } })).rejects.toThrow('offline');
  });
  it('rejects oversized queries and non-catalog UI identifiers', () => {
    expect(settingsSearchSchema.safeParse({ ...input, query: 'x'.repeat(501) }).success).toBe(false);
    expect(settingsSearchSchema.safeParse({ ...input, ui: [{ id: 'https://evil', label: 'x', description: '' }] }).success).toBe(false);
    expect(settingsSearchSchema.parse(input)).toEqual(input);
  });
});
