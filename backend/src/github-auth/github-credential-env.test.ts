import { describe, it, expect, vi } from 'vitest';
import { buildGithubCredentialEnv, metaCredentialEnv, userCredentialValues, withGithubAccount } from './github-credential-env.js';

describe('buildGithubCredentialEnv', () => {
  it('returns an empty object when there is no token', () => {
    expect(buildGithubCredentialEnv(null)).toEqual({});
    expect(buildGithubCredentialEnv('')).toEqual({});
  });

  describe('per-session GitHub account environment', () => {
    it('preserves native provider authentication unless an account was explicitly chosen', async () => {
      const env = { GH_TOKEN: 'native', OTEL: 'usage' };
      const read = vi.fn();
      expect(await withGithubAccount(env, undefined, read)).toBe(env);
      expect(read).not.toHaveBeenCalled();
    });

    it('isolates concurrent accounts and retains provider, Azure and inherited Git settings', async () => {
      const env = {
        GH_TOKEN: 'default', Github_Token: 'other-default', GH_HOST: 'other.example',
        OTEL: 'usage', AZURE_DEVOPS_PAT: 'azure', GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'false',
      };
      const read = vi.fn(async (login: string) => ({ state: 'ready' as const, token: `${login}-token` }));
      const [personal, work] = await Promise.all([
        withGithubAccount(env, 'personal', read), withGithubAccount(env, 'work_company', read),
      ]);
      expect(personal.GH_TOKEN).toBe('personal-token');
      expect(work).toMatchObject({
        GH_TOKEN: 'work_company-token', GITHUB_TOKEN: 'work_company-token', GH_HOST: 'github.com',
        OTEL: 'usage', AZURE_DEVOPS_PAT: 'azure', GIT_CONFIG_COUNT: '3',
        GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'false',
        GIT_CONFIG_KEY_1: 'credential.https://github.com.helper', GIT_CONFIG_VALUE_1: '',
      });
      expect(work.GIT_CONFIG_VALUE_2).toContain('password=${GITHUB_TOKEN}');
      expect(work).not.toHaveProperty('Github_Token');
      expect(env.GH_TOKEN).toBe('default');
      expect(env.GIT_CONFIG_COUNT).toBe('1');
    });

    it('adds a GitHub helper after native Agency authentication removed the IDE helper', async () => {
      const env = await withGithubAccount({ OTEL: 'usage' }, 'work_company',
        async () => ({ state: 'ready', token: 'work-token' }));
      expect(env.GIT_CONFIG_COUNT).toBe('2');
      expect(env.GIT_CONFIG_KEY_0).toBe('credential.https://github.com.helper');
    });

    it.each(['signed-out', 'interaction-required', 'unavailable'] as const)('never falls back to another account when %s', async (state) => {
      await expect(withGithubAccount({ GH_TOKEN: 'wrong-account' }, 'work_company', async () => ({ state })))
        .rejects.toMatchObject({ kind: state === 'unavailable' ? 'unavailable' : 'auth_required' });
    });

    it.each(['bad', '-1', '1.5', '1025'])('does not drop inherited Git settings when their count is invalid (%s)', async (count) => {
      await expect(withGithubAccount({ GIT_CONFIG_COUNT: count }, 'work_company',
        async () => ({ state: 'ready', token: 'work-token' }))).rejects.toMatchObject({ kind: 'config' });
    });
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