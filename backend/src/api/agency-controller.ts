import type { AgencyStatus } from '../agency-bootstrap/agency-bootstrapper.js';
import type { Route } from './http-contract.js';

interface AgencyControllerDeps {
  agencyStatus: () => AgencyStatus;
  /** See the provider routes: awaits asynchronous CLI discovery before the sync status read. */
  discoveryReady?: () => Promise<void>;
}

/** Route exposing whether the bundled `agency` CLI is installed. */
export function createAgencyRoutes(deps: AgencyControllerDeps): Route[] {
  return [
    {
      method: 'get',
      path: '/agency/status',
      handler: async () => {
        await deps.discoveryReady?.();
        return { status: 200, body: deps.agencyStatus() };
      },
    },
  ];
}
