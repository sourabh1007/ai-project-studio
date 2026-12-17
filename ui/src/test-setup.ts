import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';
import { afterEach } from 'vitest';

// Slower shared CI runners (notably macOS) can exceed Testing Library's 1s
// default for findBy*/waitFor under full-suite load; the per-test timeout
// still bounds a genuinely stuck test.
configure({ asyncUtilTimeout: process.env.CI ? 15_000 : 2_000 });

// Node's native storage can shadow jsdom's origin-scoped browser storage.
const browser = (globalThis as typeof globalThis & { jsdom: { window: Window } }).jsdom.window;
for (const key of ['localStorage', 'sessionStorage'] as const) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    writable: true,
    value: browser[key],
  });
}

// Explorer expansion (and other UI preferences) persist to localStorage. Clear
// it between tests so persisted state from one test can never leak into the
// next and flip a default-collapsed assertion.
afterEach(() => {
  try {
    window.localStorage.clear();
  } catch {
    /* jsdom without storage; nothing to clear */
  }
});
