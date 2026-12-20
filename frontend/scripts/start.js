'use strict';

// Keep CRA's compiler, environment loading and browser launch. Only adapt
// the dev-server v4 API used by react-scripts 5 for webpack-dev-server v5.
const { createRequire } = require('node:module');
const start = require.resolve('react-scripts/scripts/start');
const serverId = createRequire(start).resolve('webpack-dev-server');
const Server = require(serverId);
const { Router } = createRequire(serverId)('express');

function serverOptions({ https, onBeforeSetupMiddleware, onAfterSetupMiddleware,
  allowedHosts, headers, ...config }) {
  return {
    ...config,
    server: typeof https === 'object' ? { type: 'https', options: https } : https ? 'https' : 'http',
    // CRA sets wildcard CORS headers and allowedHosts by default. Let v5
    // enforce same-origin access even when no proxy is configured.
    allowedHosts: Array.isArray(allowedHosts) && allowedHosts[0] ? allowedHosts : 'auto',
    setupMiddlewares(middlewares, server) {
      const before = Router();
      const after = Router();
      onBeforeSetupMiddleware({ app: before, get _stats() { return server.stats; } });
      onAfterSetupMiddleware({ app: after });

      // Keep host and origin validation ahead of CRA's source maps and proxy.
      const assets = middlewares.findIndex(item => item.name === 'webpack-dev-middleware');
      if (assets < 0) throw new Error('Expected webpack-dev-middleware in the dev server');
      middlewares.splice(assets, 0, before);
      // Run the service worker reset before the SPA fallback rewrites its URL.
      const fallback = middlewares.findIndex(item => item.name === 'connect-history-api-fallback');
      middlewares.splice(fallback < 0 ? middlewares.length : fallback, 0, after);
      return middlewares;
    },
  };
}

if (require.main === module) {
  // Limit the substitution to CRA loading its startup module in this process.
  require.cache[serverId].exports = class extends Server {
    constructor(options, compiler) {
      super(serverOptions(options), compiler);
    }

    close() {
      this.stopCallback();
    }
  };
  try {
    require(start);
  } finally {
    require.cache[serverId].exports = Server;
  }
}

module.exports = serverOptions;
