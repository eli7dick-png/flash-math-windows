'use strict';

/*
 * app://bundle/... serves files from src/renderer with a strict CSP header.
 * A privileged standard scheme gives the UI a real origin (so ES modules and
 * the pdf.js module worker load without file:// quirks) and nothing outside
 * src/renderer can be read.
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const { APP_SCHEME, APP_HOST, CSP } = require('./security');

const RENDERER_ROOT = path.join(__dirname, '..', 'renderer');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

/** Map an app:// URL to a file under root, or null if it escapes root / is not allowed. */
function resolveAppPath(url, root = RENDERER_ROOT) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== `${APP_SCHEME}:` || u.host !== APP_HOST) return null;
  let rel;
  try {
    rel = decodeURIComponent(u.pathname);
  } catch {
    return null;
  }
  if (rel.includes('\0')) return null;
  if (rel === '/' || rel === '') rel = '/index.html';
  const full = path.normalize(path.join(root, rel));
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  if (!TYPES[path.extname(full).toLowerCase()]) return null;
  return full;
}

function registerPrivilegedScheme(protocol) {
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
  ]);
}

function handleAppProtocol(ses) {
  ses.protocol.handle(APP_SCHEME, async (request) => {
    const file = resolveAppPath(request.url);
    if (!file) return new Response('Not found', { status: 404 });
    try {
      const body = await fs.readFile(file);
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': TYPES[path.extname(file).toLowerCase()],
          'Content-Security-Policy': CSP,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Resource-Policy': 'same-origin',
        },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

module.exports = { RENDERER_ROOT, resolveAppPath, registerPrivilegedScheme, handleAppProtocol };
