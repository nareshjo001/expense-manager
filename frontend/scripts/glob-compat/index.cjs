'use strict';

// Jest 27, Workbox and rimraf 3 use glob 7's callable CommonJS export.
// Delegate matching to the patched glob, preserving their path conventions.
const { callbackify } = require('node:util');
const modern = require('glob-modern');

function legacyOptions(options) {
  return { windowsPathsNoEscape: process.platform === 'win32', magicalBraces: true, ...options };
}

function paths(files, options) {
  if (process.platform === 'win32') files = files.map(file => file.replaceAll('\\', '/'));
  return options?.nosort ? files : files.sort((a, b) => a.localeCompare(b, 'en'));
}

async function find(pattern, options) {
  return paths(await modern.glob(pattern, legacyOptions(options)), options);
}

const withCallback = callbackify(find);

function glob(pattern, options, callback) {
  if (typeof options === 'function') return withCallback(pattern, options);
  if (callback) return withCallback(pattern, options, callback);
  return find(pattern, options);
}

function sync(pattern, options) {
  return paths(modern.globSync(pattern, legacyOptions(options)), options);
}

function hasMagic(pattern, options) {
  return modern.hasMagic(pattern, legacyOptions(options));
}

module.exports = Object.assign(glob, modern, { glob, sync, hasMagic });
