import { describe, expect, it, vi } from 'vitest';
import { createGithubLogin } from './github-login.js';
import type { CredentialRead } from '../kernel/credential-read.js';

const ok = { code: 0, stdout: '', stderr: '' };
const failure = { code: 1, stderr: 'failed to move active token in keyring: Not enough memory resources are available to process this command.' };
const token = 'fixture-new-token';
const ready: CredentialRead = { state: 'ready', token };

function fixture() {
  return {
    login: vi.fn().mockResolvedValue(failure),
    identify: vi.fn().mockResolvedValue('new-account'),
    readToken: vi.fn<(login?: string) => Promise<CredentialRead>>().mockResolvedValue(ready),
    run: vi.fn().mockResolvedValue(ok).mockResolvedValueOnce({ ...ok, stdout: 'existing-account\n' }),
    sleep: vi.fn().mockResolvedValue(undefined),
  };
}

describe('GitHub keyring activation recovery', () => {
  it('retries once and succeeds when the keyring failure was transient', async () => {
    const deps = fixture();
    deps.login.mockResolvedValueOnce(failure).mockResolvedValueOnce({ code: 0, stderr: '' });
    expect(await createGithubLogin(deps)(token)).toEqual({ code: 0, stderr: '' });
    expect(deps.run).not.toHaveBeenCalled();
  });

  it('surfaces gh reason with token-like text redacted, or a plain message when gh gives none', async () => {
    const deps = fixture();
    deps.run.mockReset().mockResolvedValue({ code: 1, stdout: '', stderr: '' });
    deps.login.mockResolvedValue({ code: 1, stderr: 'failed to move active token in keyring: denied for gho_abc123\nmore' });
    const result = await createGithubLogin(deps)(token);
    expect(result.stderr).toMatch(/Credential store reported: denied for \[redacted\]$/);
    deps.login.mockResolvedValue({ code: 1, stderr: 'failed to move active token in keyring' });
    expect((await createGithubLogin(deps)(token)).stderr).not.toContain('reported');
  });

  it('uses a real timer between attempts by default', async () => {
    vi.useFakeTimers();
    try {
      const { sleep: _sleep, ...deps } = fixture();
      deps.login.mockResolvedValueOnce(failure).mockResolvedValueOnce({ code: 0, stderr: '' });
      const pending = createGithubLogin(deps)(token);
      await vi.advanceTimersByTimeAsync(750);
      expect(await pending).toEqual({ code: 0, stderr: '' });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([{ code: 0, stderr: '' }, { code: 1, stderr: 'network unavailable' }])('leaves normal login results alone: %j', async (result) => {
    const deps = fixture();
    deps.login.mockResolvedValue(result);
    expect(await createGithubLogin(deps)(token)).toEqual(result);
    expect(deps.run).not.toHaveBeenCalled();
    expect(deps.identify).not.toHaveBeenCalled();
  });

  it('repairs only account metadata after proving the new token is already saved securely and works as the default', async () => {
    const deps = fixture();
    expect(await createGithubLogin(deps)(token)).toEqual({ code: 0, stderr: '' });
    expect(deps.identify).toHaveBeenCalledWith(token);
    expect(deps.readToken.mock.calls).toEqual([['new-account'], []]);
    expect(deps.run.mock.calls).toEqual([
      [['config', 'get', '--host', 'github.com', 'user']],
      [['config', 'set', '--host', 'github.com', 'user', 'new-account']],
    ]);
    expect(JSON.stringify(deps.run.mock.calls)).not.toContain(token);
    expect(deps.login).toHaveBeenCalledTimes(2);
    expect(deps.sleep).toHaveBeenCalledWith(750);
  });

  it.each([
    { code: 1, stdout: '' },
    { code: 0, stdout: 'not/a/login' },
  ])('does not mutate unknown existing account metadata: %j', async (current) => {
    const deps = fixture();
    deps.run.mockReset().mockResolvedValue({ ...current, stderr: '' });
    expect(await createGithubLogin(deps)(token)).toMatchObject({ code: 1, stderr: expect.stringContaining('Credential store reported: Not enough memory resources') });
    expect(deps.identify).not.toHaveBeenCalled();
    expect(deps.run).toHaveBeenCalledTimes(1);
  });

  it.each([null, 'invalid/login'])('rejects an unverifiable token identity: %s', async (login) => {
    const deps = fixture();
    deps.identify.mockResolvedValue(login);
    expect((await createGithubLogin(deps)(token)).code).toBe(1);
    expect(deps.readToken).not.toHaveBeenCalled();
    expect(deps.run).toHaveBeenCalledTimes(1);
  });

  it.each<CredentialRead>([
    { state: 'unavailable' }, { state: 'signed-out' }, { state: 'ready', token: 'different-token' },
  ])('never activates an absent or different per-user credential: %j', async (read) => {
    const deps = fixture();
    deps.readToken.mockResolvedValue(read);
    expect((await createGithubLogin(deps)(token)).code).toBe(1);
    expect(deps.run).toHaveBeenCalledTimes(1);
  });

  it.each<CredentialRead>([
    { state: 'unavailable' }, { state: 'ready', token: 'old-token' },
  ])('restores the previous selection if default-token verification fails: %j', async (read) => {
    const deps = fixture();
    deps.readToken.mockResolvedValueOnce(ready).mockResolvedValueOnce(read);
    expect((await createGithubLogin(deps)(token)).code).toBe(1);
    expect(deps.run).toHaveBeenLastCalledWith(['config', 'set', '--host', 'github.com', 'user', 'existing-account']);
  });

  it('also restores the previous selection after a failed metadata write', async () => {
    const deps = fixture();
    deps.run.mockResolvedValueOnce({ ...ok, code: 1 });
    expect((await createGithubLogin(deps)(token)).code).toBe(1);
    expect(deps.readToken).toHaveBeenCalledTimes(1);
    expect(deps.run).toHaveBeenLastCalledWith(['config', 'set', '--host', 'github.com', 'user', 'existing-account']);
  });

  it('contains native and identity failures without exposing secret-bearing exception output', async () => {
    const deps = fixture();
    deps.identify.mockRejectedValue(new Error(token));
    const result = await createGithubLogin(deps)(token);
    expect(result.code).toBe(1);
    expect(result.stderr).not.toContain(token);
    expect(deps.run).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('reports an unsuccessful rollback instead of claiming the old default was restored (throws: %s)', async (throws) => {
    const deps = fixture();
    deps.readToken.mockResolvedValueOnce(ready).mockRejectedValueOnce(new Error(token));
    deps.run.mockResolvedValueOnce(ok);
    if (throws) deps.run.mockRejectedValueOnce(new Error(token));
    else deps.run.mockResolvedValueOnce({ ...ok, code: 1 });
    const result = await createGithubLogin(deps)(token);
    expect(result).toMatchObject({ code: 1, stderr: expect.stringContaining('previous default selection could not be restored') });
    expect(result.stderr).not.toContain(token);
  });
});
