import { z } from 'zod';

export const PROVIDER_SELECTION_NAMESPACE = 'providerSelection';
export const providerSelectionConfigSchema = z.object({
  providerId: z.string().trim().min(1).nullable(),
  allowInternalAgency: z.boolean().default(false),
  /**
   * A choice made without "Remember me", kept only for the desktop process that
   * made it so a respawned backend keeps the CLI while a new app launch asks again.
   */
  sessionProviderId: z.string().trim().min(1).nullable().default(null),
  sessionOwnerPid: z.number().int().positive().nullable().default(null),
});
type ProviderSelectionConfig = z.infer<typeof providerSelectionConfigSchema>;
export const providerSelectionDefaults: ProviderSelectionConfig = {
  providerId: null, allowInternalAgency: false, sessionProviderId: null, sessionOwnerPid: null,
};

/** The CLI to start with: a remembered choice, or this app session's unremembered one. */
export function initialProviderSelection(config: ProviderSelectionConfig, desktopPid: number): {
  providerId: string | null;
  remember: boolean;
} {
  if (config.providerId !== null) return { providerId: config.providerId, remember: true };
  const sameApp = desktopPid > 0 && config.sessionOwnerPid === desktopPid;
  return { providerId: sameApp ? config.sessionProviderId : null, remember: false };
}
