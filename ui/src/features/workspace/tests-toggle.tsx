import { usePersistentState } from '../../hooks/use-persistent-state.js';

/** Whether test files and test projects are shown in Code preview, Change graph and Code graph. */
export function useIncludeTests() {
  return usePersistentState('cw-include-tests', true);
}

/** A compact on/off switch for including tests, shared by the session views. */
export function TestsToggle({ include, onChange, hidden }: {
  include: boolean;
  onChange: (include: boolean) => void;
  /** How many tests are hidden right now (shown when excluded). */
  hidden: number;
}) {
  return (
    <button type="button" className="tests-toggle" role="switch" aria-checked={include}
      aria-label={!include && hidden > 0 ? `Tests, ${hidden} hidden` : 'Tests'}
      title={include ? 'Hide test files and test projects' : `Show test files and test projects${hidden > 0 ? ` (${hidden} hidden)` : ''}`}
      onClick={() => onChange(!include)}>
      <span className="tests-toggle-track" aria-hidden="true"><span className="tests-toggle-thumb" /></span>
      Tests{!include && hidden > 0 ? <span className="tests-toggle-count"> · {hidden} hidden</span> : null}
    </button>
  );
}
