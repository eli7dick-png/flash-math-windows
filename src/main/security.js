'use strict';

/*
 * Hardening shared by every window. Pure helpers are exported for tests;
 * the Electron wiring lives in installSecurity().
 */

const APP_SCHEME = 'app';
const APP_HOST = 'bundle';
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
const UI_PARTITION = 'fm-ui'; // in-memory: no cache, cookies or storage on disk

const CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'", // pdf.js may use WebAssembly image decoders; no 'unsafe-eval'
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "connect-src 'self' blob: data:",
  "media-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

function isAppUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === `${APP_SCHEME}:` && u.host === APP_HOST;
  } catch {
    return false;
  }
}

/** https links on the configured site (or mailto:) may open in the default browser. */
function isAllowedExternal(url, siteOrigin) {
  try {
    const u = new URL(url);
    if (u.protocol === 'mailto:') return true;
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && /^(127\.0\.0\.1|localhost)$/.test(u.hostname))) return false;
    return u.origin === new URL(siteOrigin).origin;
  } catch {
    return false;
  }
}

/**
 * Keyboard shortcuts blocked in production. Returns a short tag for the
 * renderer toast, 'devtools'/'reload' for silent blocks, or null to allow.
 */
function blockedShortcut(input, { isDev = false } = {}) {
  if (!input || input.type !== 'keyDown') return null;
  const key = String(input.key || '').toLowerCase();
  const mod = Boolean(input.control || input.meta);
  if (mod && key === 'p') return 'print';
  if (mod && key === 's') return 'save';
  if (mod && ['o', 'u', 'j'].includes(key)) return 'blocked';
  if (mod && input.shift && ['i', 'j', 'c'].includes(key)) return isDev ? null : 'devtools';
  if (key === 'f12') return isDev ? null : 'devtools';
  if (!isDev && (key === 'f5' || (mod && key === 'r'))) return 'reload';
  if (mod && ['+', '=', '-', '0'].includes(key)) return 'zoom'; // page zoom off; the viewer has its own zoom
  return null;
}

function secureWebPreferences({ preload, isDev, extra = {} }) {
  return {
    preload,
    partition: UI_PARTITION,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    devTools: Boolean(isDev),
    spellcheck: false,
    navigateOnDragDrop: false,
    safeDialogs: true,
    enableWebSQL: false,
    autoplayPolicy: 'user-gesture-required',
    ...extra,
  };
}

/**
 * Wire hardening into Electron. Call once, after app 'ready'.
 * @param {object} deps { app, session, shell, isDev, siteOrigin, onBlockedShortcut }
 */
function installSecurity({ app, session, shell, isDev, siteOrigin, onBlockedShortcut = () => {} }) {
  const ses = session.fromPartition(UI_PARTITION);

  // No permissions of any kind (camera, clipboard read, notifications, ...).
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  if (ses.setDevicePermissionHandler) ses.setDevicePermissionHandler(() => false);
  if (ses.setDisplayMediaRequestHandler) ses.setDisplayMediaRequestHandler((_req, cb) => cb({}));

  // UI windows never talk to the network: all API traffic goes through the
  // main process (net.fetch on the default session).
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'file://*/*', 'ftp://*/*'] }, (_d, cb) =>
    cb({ cancel: true })
  );
  ses.on('will-download', (e) => e.preventDefault());

  app.on('browser-window-created', (_e, win) => {
    win.setContentProtection(true);
    win.setMenu(null);
  });

  app.on('web-contents-created', (_e, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (isAllowedExternal(url, siteOrigin)) shell.openExternal(url);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (e, url) => {
      if (isAppUrl(url)) return;
      e.preventDefault();
      if (isAllowedExternal(url, siteOrigin)) shell.openExternal(url);
    });
    contents.on('will-redirect', (e, url) => {
      if (!isAppUrl(url)) e.preventDefault();
    });
    contents.on('will-attach-webview', (e) => e.preventDefault());
    contents.on('will-frame-navigate', (e) => {
      if (!isAppUrl(e.url)) e.preventDefault();
    });
    contents.on('before-input-event', (e, input) => {
      const tag = blockedShortcut(input, { isDev });
      if (tag) {
        e.preventDefault();
        if (tag === 'print' || tag === 'save') onBlockedShortcut(contents, tag);
      }
    });
    contents.on('context-menu', (e) => e.preventDefault());
    if (!isDev) {
      contents.on('devtools-opened', () => contents.closeDevTools());
    }
  });

  return ses;
}

module.exports = {
  APP_SCHEME,
  APP_HOST,
  APP_ORIGIN,
  UI_PARTITION,
  CSP,
  isAppUrl,
  isAllowedExternal,
  blockedShortcut,
  secureWebPreferences,
  installSecurity,
};
