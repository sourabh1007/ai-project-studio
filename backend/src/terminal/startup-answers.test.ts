import { describe, expect, it } from 'vitest';
import { decodeKeys, matchStartupAnswer, SUGGESTED_STARTUP_ANSWERS } from './startup-answers.js';

describe('startup answers', () => {
  it('decodes named keys and keeps unknown names literally', () => {
    expect(decodeKeys('y{enter}')).toBe('y\r');
    expect(decodeKeys('{Down}{TAB}{esc}{space}{up}')).toBe('\x1b[B\t\x1b \x1b[A');
    expect(decodeKeys('{home}')).toBe('{home}');
  });

  it('matches the first enabled rule and skips invalid patterns', () => {
    const rules = [
      { id: 'bad', label: '', pattern: '(', keys: 'x', enabled: true },
      { id: 'off', label: '', pattern: 'trust', keys: 'n', enabled: false },
      { id: 'on', label: '', pattern: 'trust', keys: '{enter}', enabled: true },
    ];
    expect(matchStartupAnswer('Do you trust this folder?', rules)?.id).toBe('on');
    expect(matchStartupAnswer('ready', rules)).toBeNull();
    expect(SUGGESTED_STARTUP_ANSWERS.every((rule) => !rule.enabled)).toBe(true);
  });
});
