'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { promisify } = require('node:util');
const { createRequire } = require('node:module');

test('legacy glob consumers keep sync, callback and promisified matching', async () => {
  const cwd = path.resolve(__dirname, '..');
  const pattern = path.join('src', '{index,App}.js');
  const expected = ['src/App.js', 'src/index.js'];
  for (const name of ['jest-config', 'workbox-build', 'rimraf', 'test-exclude']) {
    const glob = createRequire(require.resolve(name))('glob');
    assert.equal(glob.hasMagic(pattern), true, name);
    assert.deepEqual(glob.sync(pattern, { cwd }), expected, name);
    assert.deepEqual(await promisify(glob)(pattern, { cwd }), expected, name);
  }
  const glob = require('glob');
  assert.deepEqual(await promisify(glob)('package.json'), ['package.json']);
  assert.deepEqual(glob.sync(pattern, { cwd, ignore: 'src/App.js' }), ['src/index.js']);
});

test('CRA development hooks run after host checks and before route fallback', () => {
  const serverOptions = require('./start');
  const options = {
    allowedHosts: 'all',
    headers: { 'Access-Control-Allow-Origin': '*' },
    https: false,
    onBeforeSetupMiddleware(server) {
      assert.equal(server._stats, stats);
      server.app.use(function sourceMaps() {});
    },
    onAfterSetupMiddleware(server) {
      server.app.use(function serviceWorker() {});
    },
  };
  const stats = {};
  const config = serverOptions(options);
  assert.equal(config.server, 'http');
  assert.equal(config.headers, undefined);
  assert.equal(config.allowedHosts, 'auto');
  const stack = ['host-header-check', 'cross-origin-header-check', 'webpack-dev-middleware',
    'connect-history-api-fallback'].map(name => ({ name }));
  const result = config.setupMiddlewares(stack, { stats });
  assert.deepEqual(result.map(item => item.stack?.[0].name || item.name), [
    'host-header-check', 'cross-origin-header-check', 'sourceMaps',
    'webpack-dev-middleware', 'serviceWorker', 'connect-history-api-fallback',
  ]);

  const https = { cert: 'test', key: 'test' };
  const secure = serverOptions({ ...options, https, allowedHosts: ['dev.local'] });
  assert.deepEqual(secure.server, { type: 'https', options: https });
  assert.deepEqual(secure.allowedHosts, ['dev.local']);
});
