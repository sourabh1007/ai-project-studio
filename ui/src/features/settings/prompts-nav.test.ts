import { afterEach, describe, expect, it, vi } from 'vitest';
import { OPEN_PROMPT_SETTINGS_EVENT, openPromptSettings, takePromptSettingsAnchor } from './prompts-nav.js';

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe('prompt settings deep links', () => {
  it('broadcasts the target and hands the anchor to the next settings view once', () => {
    const listener = vi.fn();
    window.addEventListener(OPEN_PROMPT_SETTINGS_EVENT, listener);
    openPromptSettings('prompt-entry-review-system');
    window.removeEventListener(OPEN_PROMPT_SETTINGS_EVENT, listener);
    expect((listener.mock.calls[0]![0] as CustomEvent).detail).toEqual({ anchorId: 'prompt-entry-review-system' });
    expect(takePromptSettingsAnchor()).toBe('prompt-entry-review-system');
    expect(takePromptSettingsAnchor()).toBeNull();
  });

  it('still opens the tab without auto-scroll when session storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    const listener = vi.fn();
    window.addEventListener(OPEN_PROMPT_SETTINGS_EVENT, listener);
    openPromptSettings('prompt-entry-x');
    window.removeEventListener(OPEN_PROMPT_SETTINGS_EVENT, listener);
    expect(listener).toHaveBeenCalledOnce();
    expect(takePromptSettingsAnchor()).toBeNull();
  });
});
