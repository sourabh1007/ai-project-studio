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
afterEach(async () => {
  // Shared window-wide stores must not carry cached state between tests either.
  // Imported lazily so each test file resets the instances its components used.
  const resets = [
    async () => (await import('./hooks/use-provider-bootstrap.js')).resetProviderBootstrapStore(),
    async () => (await import('./lib/live-store.js')).liveStore.reset(),
    async () => (await import('./lib/notification-center.js')).resetNotificationCenterForTests(),
    async () => (await import('./lib/notification-preferences.js')).resetNotificationPreferencesForTests(),
  ];
  // A test file may replace these modules with mocks that lack the reset.
  await Promise.all(resets.map((reset) => reset().catch(() => {})));
  try {
    window.localStorage.clear();
  } catch {
    /* jsdom without storage; nothing to clear */
  }
});
