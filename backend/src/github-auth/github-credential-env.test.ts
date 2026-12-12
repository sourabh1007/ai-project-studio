import { describe, it, expect } from 'vitest';
import { buildGithubCredentialEnv, metaCredentialEnv, userCredentialValues } from './github-credential-env.js';

describe('buildGithubCredentialEnv', () => {
  it('returns an empty object when there is no token', () => {
    expect(buildGithubCredentialEnv(null)).toEqual({});
    expect(buildGithubCredentialEnv('')).toEqual({});
  });

  it('exposes the token as GITHUB_TOKEN and GH_TOKEN', () => {
    const env = buildGithubCredentialEnv('gho_abc123');
    expect(env.GITHUB_TOKEN).toBe('gho_abc123');
    expect(env.GH_TOKEN).toBe('gho_abc123');
  });

  it('disables interactive prompts and installs an inline github.com helper', () => {
    const env = buildGithubCredentialEnv('gho_abc123');
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(env.GIT_CONFIG_COUNT).toBe('2');
    expect(env.GIT_CONFIG_KEY_0).toBe('credential.https://github.com.helper');
    expect(env.GIT_CONFIG_VALUE_0).toBe('');
    expect(env.GIT_CONFIG_KEY_1).toBe('credential.https://github.com.helper');
    expect(env.GIT_CONFIG_VALUE_1).toContain('password=${GITHUB_TOKEN}');
  });
});

describe('metaCredentialEnv', () => {
  const env = { PATH: '/bin', GH_TOKEN: 'ide', GITHUB_TOKEN: 'ide', Github_Token: 'ide', ...buildGithubCredentialEnv('ide') };

  it('keeps the IDE token for ide-token', () => {
    expect(metaCredentialEnv(env, 'ide-token', {})).toBe(env);
  });

  it('drops the injected token and git helper (any casing) for provider-default, keeping other variables', () => {
    expect(metaCredentialEnv(env, 'provider-default', {})).toEqual({ PATH: '/bin' });
  });

  it('restores credentials the user set themselves', () => {
    expect(metaCredentialEnv(env, 'provider-default', { GH_TOKEN: 'mine', GITHUB_TOKEN: '', GIT_CONFIG_COUNT: '1' }))
      .toEqual({ PATH: '/bin', GH_TOKEN: 'mine', GIT_CONFIG_COUNT: '1' });
  });

  it('captures only the variables the IDE injects from the original environment', () => {
    expect(userCredentialValues({ GH_TOKEN: 'mine', OTHER: 'x' })).toEqual({
      GITHUB_TOKEN: undefined, GH_TOKEN: 'mine', GIT_TERMINAL_PROMPT: undefined, GIT_CONFIG_COUNT: undefined,
      GIT_CONFIG_KEY_0: undefined, GIT_CONFIG_VALUE_0: undefined, GIT_CONFIG_KEY_1: undefined, GIT_CONFIG_VALUE_1: undefined,
    });
  });
});