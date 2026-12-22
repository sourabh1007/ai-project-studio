import { describe, expect, it } from 'vitest';
import {
  classifyFailure, clean, cleanList, dayStart, extractJsonArray, extractJsonObject, isMe, localDay, meetingAvailability,
  similarity, zonedToUtc,
} from './meeting-support.js';

const me = { id: 'u1', displayName: 'Sourabh Jain', mail: 'me@contoso.com', upn: null };

describe('meeting support helpers', () => {
  it('extracts the JSON object between a status line and trailing correlation ids', () => {
    expect(extractJsonObject('Calendar view retrieved successfully.\n{"value":[1]}\nCorrelationId: x, TimeStamp: y')).toEqual({ value: [1] });
    expect(extractJsonObject('no json')).toBeNull();
    expect(extractJsonObject('{ broken }')).toBeNull();
    expect(extractJsonObject('} reversed {')).toBeNull();
    expect(extractJsonObject('[1]{"a":1}x[2]')).toEqual({ a: 1 });
    expect(extractJsonObject('{"a":1} and {"b":2}')).toBeNull();
  });

  it('finds the first balanced parseable array in prose, fences and strings', () => {
    expect(extractJsonArray('Here you go:\n```json\n[{"subject":"A [draft]","n":"x\\"]"}]\n```')).toEqual([{ subject: 'A [draft]', n: 'x"]' }]);
    expect(extractJsonArray('see [1] then [not json] then [2, [3]]')).toEqual([1]);
    expect(extractJsonArray('[not json] then [2, [3]]')).toEqual([2, [3]]);
    expect(extractJsonArray('unbalanced [1, 2')).toBeNull();
    expect(extractJsonArray('nothing')).toBeNull();
  });

  it('classifies Graph failures as unavailable rather than pass failures', () => {
    expect(classifyFailure('Failed to get meeting transcript (Forbidden): 3003')).toBe('forbidden');
    expect(classifyFailure('User does not have access to lookup meeting')).toBe('forbidden');
    expect(classifyFailure('NotFound')).toBe('not-found');
    expect(classifyFailure('Bad Request')).toBe('unavailable');
    expect(classifyFailure('TaskCanceledException: timeout')).toBe('error');
  });

  it('matches the user by address, display name or "Last, First"', () => {
    expect(isMe(me, 'Someone', 'ME@contoso.com ')).toBe(true);
    expect(isMe({ ...me, mail: null, upn: 'upn@contoso.com' }, null, 'upn@contoso.com')).toBe(true);
    expect(isMe(me, 'sourabh jain')).toBe(true);
    expect(isMe(me, 'Jain, Sourabh')).toBe(true);
    expect(isMe(me, 'Sourabh')).toBe(false);
    expect(isMe(me, '  ')).toBe(false);
    expect(isMe(me, undefined, 'other@contoso.com')).toBe(false);
  });

  it('scores subject similarity on word sets', () => {
    expect(similarity('Weekly sync', 'weekly SYNC!')).toBe(1);
    expect(similarity('Weekly sync', 'Sync planning')).toBeCloseTo(1 / 3);
    expect(similarity('', 'x')).toBe(0);
  });

  it('converts zoned wall-clock times and local days', () => {
    expect(zonedToUtc('2026-12-18T09:00:00.0000000', 'UTC')).toBe(Date.parse('2026-12-18T09:00:00Z'));
    expect(zonedToUtc('2026-12-18T09:00:00', null)).toBe(Date.parse('2026-12-18T09:00:00Z'));
    expect(zonedToUtc('2026-12-18T09:00:00+05:30', 'America/New_York')).toBe(Date.parse('2026-12-18T03:30:00Z'));
    expect(zonedToUtc('2026-12-18T09:00:00', 'Asia/Kolkata')).toBe(Date.parse('2026-12-18T03:30:00Z'));
    expect(zonedToUtc('2026-07-01T09:00:00', 'America/New_York')).toBe(Date.parse('2026-07-01T13:00:00Z'));
    expect(zonedToUtc('2026-12-18T09:00:00', 'India Standard Time')).toBeNull();
    expect(zonedToUtc('not a date', 'UTC')).toBeNull();
    expect(localDay('2026-12-18T20:00:00Z', 'Asia/Kolkata')).toBe('2026-12-19');
    expect(dayStart('2026-12-19', 'Asia/Kolkata')).toBe(Date.parse('2026-12-18T18:30:00Z'));
  });

  it('cleans untrusted text and lists', () => {
    expect(clean('  [Design review](https://x/y)\n notes ')).toBe('Design review notes');
    expect(clean(42)).toBe('');
    expect(clean('abcdef', 3)).toBe('abc');
    expect(cleanList(['a', 'a', ' ', { text: 'b' }, { title: 'c' }, { other: 1 }, null], 3)).toEqual(['a', 'b', 'c']);
    expect(cleanList('nope')).toEqual([]);
  });

  it('explains why meeting tracking is unavailable', () => {
    const ready = { eligible: true, executable: 'C:/agency.exe', mcpEnabled: true, policy: 'native' };
    expect(meetingAvailability(ready)).toEqual({ available: true, reason: null });
    expect(meetingAvailability({ ...ready, eligible: false }).reason).toMatch(/Microsoft employees/);
    expect(meetingAvailability({ ...ready, executable: null }).reason).toMatch(/Install and sign in/);
    expect(meetingAvailability({ ...ready, executable: 'agency.cmd' }).reason).toMatch(/Install and sign in/);
    expect(meetingAvailability({ ...ready, mcpEnabled: false }).reason).toMatch(/mcp.enabled/);
    expect(meetingAvailability({ ...ready, policy: 'isolated' }).reason).toMatch(/headlessPolicies/);
  });
});
