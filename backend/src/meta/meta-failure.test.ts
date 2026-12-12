import { describe, expect, it } from 'vitest';
import { classifyMetaFailure, isCredentialFailure, metaFailureSummary } from './meta-failure.js';

const reported = 'ACP error -32603: 401 "unauthorized: token authentication failed\\n": 🤖 Agency 2026.12.8.1 | '
  + '📁 Log directory: C:\\Users\\me\\AppData\\Local\\agency\\logs\\session_1 | '
  + 'Failed to reclaim scratch directory "C:\\\\x\\\\agency-plugin-1": Access is denied. (os error 5) | '
  + 'Failed to reclaim scratch directory "C:\\\\x\\\\agency-plugin-2": Access is denied. (os error 5) (+14 more line(s))';

describe('classifyMetaFailure', () => {
  it('reads the reported Agency 401 as an auth failure with a clean summary', () => {
    expect(classifyMetaFailure(reported)).toEqual({
      kind: 'auth',
      summary: 'ACP error -32603: 401 "unauthorized: token authentication failed\\n"',
    });
  });

  it.each([
    ['Bad credentials', 'auth'],
    ['You are not logged in. Please run /login', 'auth'],
    ['token has expired', 'auth'],
    ['HTTP 403 Forbidden', 'access'],
    ['No active Copilot subscription for this account', 'access'],
    ['429 Too Many Requests', 'quota'],
    ['You have exceeded your premium requests', 'quota'],
    ['Model "gpt-x" is not available', 'model'],
    ['The turn timed out after 300000ms', 'timeout'],
    ['ACP process exited (code 1)', 'process'],
    ['spawn agency ENOENT', 'process'],
    ['Something odd happened', 'unknown'],
  ])('classifies %s as %s', (text, kind) => {
    expect(classifyMetaFailure(text).kind).toBe(kind);
  });

  it('keeps the first meaningful line, falling back to the text, and caps it', () => {
    expect(metaFailureSummary('🤖 Agency 1.0\nreal problem here\nmore')).toBe('real problem here');
    expect(metaFailureSummary('   ')).toBe('');
    expect(metaFailureSummary('x'.repeat(400))).toHaveLength(300);
  });

  it('treats only auth and access as credential problems', () => {
    expect(['auth', 'access', 'quota', 'unknown'].map((kind) => isCredentialFailure(kind as never)))
      .toEqual([true, true, false, false]);
  });
});
