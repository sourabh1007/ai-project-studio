import { describe, expect, it } from 'vitest';
import { describeReviewCapacity, describeReviewFailure, reviewFailureClass, summarizeReviewFailures } from './review-failure.js';

describe('review failure classes', () => {
  it.each([
    ['Failed to fetch', 'connection'],
    ['No warm metasession became ready within 120s.', 'capacity'],
    ['Provider timed out after 300000ms (waited 2.0s for a session, ran 298.0s)', 'timeout'],
    ['The reviewer returned invalid JSON.', 'ai'],
    ['Authentication required', 'provider'],
    [null, 'provider'],
  ] as const)('infers %s as %s', (message, expected) => {
    expect(reviewFailureClass(message)).toBe(expected);
  });

  it('prefers the backend class and never surfaces raw transport errors as technical details', () => {
    const groups = summarizeReviewFailures([
      { error: 'Failed to fetch' },
      { error: 'Provider timed out', failureClass: 'timeout' },
      { error: 'Provider timed out', failureClass: 'timeout' },
      { error: null, failureClass: 'capacity' },
    ]);
    expect(groups.map((group) => [group.failureClass, group.count])).toEqual([['timeout', 2], ['connection', 1], ['capacity', 1]]);
    expect(groups[0]).toMatchObject({ title: 'The reviewer ran out of time', details: ['Provider timed out'] });
    expect(groups[1].details).toEqual([]);
    expect(describeReviewFailure('Bad output', 'ai')).toMatchObject({ title: 'The reviewer returned an unusable result', details: ['Bad output'] });
  });

  it('describes what a run waits for', () => {
    expect(describeReviewCapacity(null)).toBeNull();
    expect(describeReviewCapacity({ state: 'ready', ready: 1, starting: 0, target: 4, waitedMs: 0 })).toBeNull();
    expect(describeReviewCapacity({ state: 'waiting', ready: 0, starting: 2, target: 4, waitedMs: 0 }))
      .toBe('Waiting for metasessions — 2 of 4 starting…');
    expect(describeReviewCapacity({ state: 'waiting', ready: 0, starting: 0, target: 4, waitedMs: 0, reason: 'Low memory.' }))
      .toBe('Waiting for a metasession (Low memory.)…');
    expect(describeReviewCapacity({ state: 'cold-fallback', ready: 0, starting: 0, target: 4, waitedMs: 0 }))
      .toContain('run on one-off CLI processes');
    expect(describeReviewCapacity({ state: 'unavailable', ready: 0, starting: 0, target: 4, waitedMs: 0, reason: 'Sign in.' }))
      .toBe('No metasession became ready (Sign in.).');
  });
});
