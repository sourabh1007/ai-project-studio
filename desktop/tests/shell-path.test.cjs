'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hydratePath, mergePath, wellKnownDirs } = require('../shell-path.cjs');

const shellReturning = (stdout, error = null) => (file, args, options, callback) => {
  callback(error, stdout);
  return { file, args, options };
};

test('hydratePath leaves Windows PATH untouched without spawning a shell', async () => {
  let spawned = false;
  const result = await hydratePath({
    platform: 'win32', env: { PATH: 'C:\\bin' }, execFileImpl: () => { spawned = true; },
  });
  assert.equal(result, 'C:\\bin');
  assert.equal(spawned, false);
});

test('hydratePath prefers the login-shell PATH and ignores profile banners', async () => {
  let call;
  const result = await hydratePath({
    platform: 'darwin', home: '/Users/me', env: { PATH: '/usr/bin:/bin', SHELL: '/bin/zsh' },
    execFileImpl: (file, args, options, callback) => {
      call = { file, args, options };
      callback(null, 'Welcome!\n__CW_PATH__/opt/homebrew/bin:/usr/bin__CW_PATH__\n');
    },
  });
  assert.equal(call.file, '/bin/zsh');
  assert.equal(call.args[0], '-ilc');
  assert.equal(call.options.timeout, 4000);
  assert.equal(result, [
    '/opt/homebrew/bin', '/usr/bin', '/bin', '/opt/homebrew/sbin', '/usr/local/bin',
    '/Users/me/.local/bin', '/Users/me/.npm-global/bin',
  ].join(':'));
});

test('hydratePath falls back to inherited and well-known dirs when the shell fails or hangs', async () => {
  const logs = [];
  const failed = await hydratePath({
    platform: 'linux', home: '/home/me', env: {},
    execFileImpl: shellReturning('', new Error('timed out')), log: (line) => logs.push(line),
  });
  assert.equal(failed, '/usr/local/bin:/home/me/.local/bin:/home/me/.npm-global/bin');
  assert.match(logs[0], /\/bin\/sh/);
  const noMarker = await hydratePath({
    platform: 'darwin', home: '/h', env: { PATH: '/usr/bin' }, execFileImpl: shellReturning('no markers'),
  });
  assert.ok(noMarker.startsWith('/usr/bin:/opt/homebrew/bin'));
  const thrown = await hydratePath({
    platform: 'darwin', home: '/h', env: { PATH: '/usr/bin' }, execFileImpl: () => { throw new Error('EACCES'); },
  });
  assert.equal(thrown, noMarker);
});

test('mergePath and wellKnownDirs de-duplicate and stay empty on Windows', () => {
  assert.equal(mergePath(['/a', '', '/b'], ['/a', '/c']), '/a:/b:/c');
  assert.deepEqual(wellKnownDirs('win32', 'C:\\Users\\me'), []);
});
