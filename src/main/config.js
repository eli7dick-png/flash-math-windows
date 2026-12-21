'use strict';

// Loads config/app.config.json (the single source for the API base URL and
// site links). For local testing against the mock server, FM_API_BASE
// overrides apiBase, but only when the app is NOT packaged, so a shipped
// build can never be pointed at another server by an environment variable.
const fs = require('node:fs');
const path = require('node:path');

const CONFIG_PATH = path.join(__dirname, '..', '..', 'config', 'app.config.json');

function stripSlash(s) {
  return String(s || '').replace(/\/+$/, '');
}

function loadConfig({ isPackaged = false, env = process.env, file = CONFIG_PATH } = {}) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  let apiBase = stripSlash(raw.apiBase);
  if (!isPackaged && env.FM_API_BASE) apiBase = stripSlash(env.FM_API_BASE);
  const u = new URL(apiBase);
  if (u.protocol !== 'https:' && !(u.hostname === '127.0.0.1' || u.hostname === 'localhost')) {
    throw new Error(`apiBase must be https (got ${apiBase})`);
  }
  const links = {};
  for (const [k, v] of Object.entries(raw.links || {})) {
    links[k] = /^[a-z]+:/i.test(v) ? v : apiBase + (v.startsWith('/') ? v : `/${v}`);
  }
  return {
    apiBase,
    origin: u.origin,
    identityUrl: apiBase + (raw.identityPath || '/.netlify/identity'),
    apiUrl: apiBase + (raw.apiPath || '/api'),
    links,
    printDpi: Number(raw.printDpi) || 200,
    requestTimeoutMs: Number(raw.requestTimeoutMs) || 30000,
    printReadyTimeoutMs: Number(raw.printReadyTimeoutMs) || 90000,
  };
}

module.exports = { loadConfig, CONFIG_PATH };
