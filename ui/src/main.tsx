import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ApiProvider, apiClient } from './app/api-context.js';
import { App } from './App.js';
import { AutomationReadinessProvider } from './app/automation-readiness.js';
import { DesktopLifecycle } from './app/desktop-lifecycle.js';
import { ErrorBoundary } from './components/error-boundary.js';
import { ProviderInstallGate } from './features/bootstrap/provider-install-gate.js';
import {
  TabPopout,
  readTabPopoutFromLocation,
} from './features/workspace/tab-popout.js';
import './styles/fonts.css';
import './styles/design-tokens.css';
import './styles/app.css';
// Last: the shared interaction/motion layer overrides per-feature motion.
import './styles/motion.css';
import { resolveApiBase } from './lib/api-base.js';
import { createClientLogReporter, describeThrown, installClientLogReporter, reportClientError } from './lib/client-log.js';
import { installPressFeedback } from './lib/press-feedback.js';

const container = document.getElementById('root');
if (!container) {
  throw new Error('Root element #root not found');
}

// A detached window renders only its one tab (a session terminal or an agent
// board), not the full IDE. The main process encodes the tab into the URL when
// it spawns the window.
const popout = readTabPopoutFromLocation(
  window.location.search,
  window.location.hash,
);

// Failures in this window go to the app log next to the backend's, so one file
// tells the whole story of a problem.
const logBase = resolveApiBase(window.__CW_API_BASE__, import.meta.env.VITE_API_BASE);
installClientLogReporter(createClientLogReporter({
  send: (entries) => fetch(`${logBase}/client-logs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entries: entries.map((entry) => ({ ...entry, view: popout ? `popout:${popout.tab.kind}` : 'main' })) }),
  }),
  now: () => Date.now(),
  schedule: (flush, ms) => { window.setTimeout(flush, ms); },
}));
window.addEventListener('error', (event) => {
  const thrown = describeThrown(event.error ?? event.message);
  reportClientError({ level: 'error', source: 'window', message: thrown.message,
    detail: event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : undefined, stack: thrown.stack });
});
window.addEventListener('unhandledrejection', (event) => {
  const thrown = describeThrown(event.reason);
  reportClientError({ level: 'error', source: 'promise', message: thrown.message, stack: thrown.stack });
});

installPressFeedback();

createRoot(container).render(
  <StrictMode>
    <DesktopLifecycle>
      <ErrorBoundary>
        <ApiProvider value={apiClient}>
          <AutomationReadinessProvider>
            {popout ? (
              <TabPopout tab={popout.tab} label={popout.label} />
            ) : (
              <ProviderInstallGate>
                <App />
              </ProviderInstallGate>
            )}
          </AutomationReadinessProvider>
        </ApiProvider>
      </ErrorBoundary>
    </DesktopLifecycle>
  </StrictMode>,
);
