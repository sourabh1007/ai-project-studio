import { describe, expect, it } from 'vitest';
import { ProviderError, ValidationError } from '../kernel/error-types.js';
import { ProcessAdmissionError } from '../kernel/process-admission.js';
import { MetaSessionsUnavailableError, type MetaHealth } from '../meta/meta-recovery.js';
import { MetaAbortError } from '../meta/meta-runner.js';
import { classifyReviewFailure } from './review-failure.js';

const health = (state: MetaHealth['state']) => ({ state, message: 'Sign in again.' }) as MetaHealth;

describe('classifyReviewFailure', () => {
  it.each([
    ['a class the runner already recorded', new ProviderError('x', { failureClass: 'ai' }), false, 'ai', false],
    ['a recorded transient class', new ProviderError('x', { failureClass: 'capacity', transient: true }), true, 'capacity', true],
    ['recovery that is still running', new MetaSessionsUnavailableError(health('recovering')), false, 'capacity', true],
    ['metasessions needing the user', new MetaSessionsUnavailableError(health('needs-action')), false, 'provider', false],
    ['a full admission queue', new ProcessAdmissionError('queue-full'), false, 'capacity', true],
    ['a wait for a session that expired', new MetaAbortError({ kind: 'timed_out', timeoutMs: 1, termination: 'not-started' }), false, 'capacity', true],
    ['a dispatched turn that timed out', new MetaAbortError({ kind: 'timed_out', timeoutMs: 1, termination: 'not-started' }), true, 'timeout', false],
    ['a turn that ran out of time', new MetaAbortError({ kind: 'timed_out', timeoutMs: 1, termination: 'confirmed' }), false, 'timeout', false],
    ['an unavailable warm pool', new ValidationError('The warm pool is unavailable.'), false, 'capacity', true],
    ['a lost worker after dispatch', new Error('ACP session exited unexpectedly'), true, 'provider', true],
    ['an upstream outage', 'HTTP 503 Service Unavailable', true, 'provider', true],
    ['a timeout reported as text', new Error('Provider timed out after 5ms (waited 1.0s for a session, ran 4.0s)'), true, 'timeout', false],
    ['unusable model output', new Error('Invalid JSON review'), true, 'ai', false],
    ['a CLI failure', new Error('Authentication required'), true, 'provider', false],
    ['a cancellation', new MetaAbortError({ kind: 'aborted', termination: 'not-started' }), false, 'provider', false],
  ])('classifies %s', (_name, error, dispatched, failureClass, transient) => {
    expect(classifyReviewFailure(error, dispatched)).toEqual({ failureClass, transient });
  });
});
