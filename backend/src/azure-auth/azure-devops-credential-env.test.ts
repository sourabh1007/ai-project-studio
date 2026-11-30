import { describe, expect, it } from 'vitest';
import {
  AZURE_DEVOPS_CREDENTIAL_ENV_KEYS,
  AZURE_DEVOPS_UNSAFE_CHILD_ENV_KEYS,
  buildAzureDevOpsCredentialEnv,
  scrubUnsafeChildCredentials,
} from './azure-devops-credential-env.js';

describe('buildAzureDevOpsCredentialEnv', () => {
  it('returns an empty object when there is no token', () => {
    expect(buildAzureDevOpsCredentialEnv(null)).toEqual({});
    expect(buildAzureDevOpsCredentialEnv('')).toEqual({});
  });

  it('exposes the token under common Azure DevOps MCP/tool variables', () => {
    const env = buildAzureDevOpsCredentialEnv('ado-token');

    expect(env.AZURE_DEVOPS_EXT_PAT).toBe('ado-token');
    expect(env.AZURE_DEVOPS_PAT).toBe('ado-token');
    expect(env.ADO_PAT).toBe('ado-token');
    expect(env.AZDO_PAT).toBe('ado-token');
  });

  it('never publishes the token as the Azure Pipelines job token', () => {
    const env = buildAzureDevOpsCredentialEnv('ado-token');
    for (const key of AZURE_DEVOPS_UNSAFE_CHILD_ENV_KEYS) {
      expect(env).not.toHaveProperty(key);
      expect(AZURE_DEVOPS_CREDENTIAL_ENV_KEYS).not.toContain(key);
    }
  });

  it('scrubs an inherited job token without touching other variables', () => {
    const env: NodeJS.ProcessEnv = { SYSTEM_ACCESSTOKEN: 'leaked', AZURE_DEVOPS_EXT_PAT: 'kept', PATH: 'p' };
    scrubUnsafeChildCredentials(env);
    expect(env).toEqual({ AZURE_DEVOPS_EXT_PAT: 'kept', PATH: 'p' });
  });

  it('keeps inherited GCM/Git auth non-interactive', () => {
    const env = buildAzureDevOpsCredentialEnv('ado-token');

    expect(env.GCM_INTERACTIVE).toBe('never');
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(env.GCM_MSAUTH_USEBROKER).toBe('false');
    expect(env.GCM_AZREPOS_CREDENTIALTYPE).toBe('oauth');
  });

  it('lists every key that must be cleared on sign-out or refresh failure', () => {
    expect(new Set(AZURE_DEVOPS_CREDENTIAL_ENV_KEYS)).toEqual(
      new Set(Object.keys(buildAzureDevOpsCredentialEnv('ado-token'))),
    );
  });
});
