'use strict';

const path = require('node:path');
const { app, BrowserWindow, Menu, ipcMain, net, protocol, safeStorage, session, shell } = require('electron');

const { loadConfig } = require('./config');
const { Auth, AuthError, TokenStore } = require('./auth');
const { Api, ApiError, validDocId } = require('./api');
const { PrinterService } = require('./printer-service');
const { runPrintJob, PrintError } = require('./print-job');
const { registerPrivilegedScheme, handleAppProtocol } = require('./protocol');
const { APP_ORIGIN, installSecurity, secureWebPreferences, isAppUrl } = require('./security');

// ---------- environment ----------
// Production = packaged build. FM_DEV only has effect in an unpackaged checkout.
const isDev = !app.isPackaged && process.env.FM_DEV === '1';
const isE2E = !app.isPackaged && Boolean(process.env.FM_E2E_DIR);
const config = loadConfig({ isPackaged: app.isPackaged });

const PRELOAD = path.join(__dirname, '..', 'preload', 'preload.js');
const LINK_KEYS = new Set(['site', 'forgotPassword', 'subscribe', 'privacy', 'support']);

// Must happen before 'ready'.
app.enableSandbox();
registerPrivilegedScheme(protocol);
// MSIX packages get their identity from the package; only set an AUMID for the NSIS/dev build.
if (process.platform === 'win32' && !process.windowsStore) app.setAppUserModelId('com.flashmath.viewer'); // = appId in electron-builder.yml
if (isE2E) {
  // Headless CI/Linux runs: no GPU, no OS keyring prompts.
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('password-store', 'basic');
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let mainWindow = null;
let auth;
let api;
let printers;
let printing = false;

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 760,
    minHeight: 560,
    show: false,
    title: 'Flash Math',
    backgroundColor: '#f6f1e7',
    autoHideMenuBar: true,
    webPreferences: secureWebPreferences({ preload: PRELOAD, isDev }),
  });
  win.setContentProtection(true); // screenshots / recordings / screen share show black (Windows 10 2004+)
  win.setMenu(null);
  win.once('ready-to-show', () => {
    if (!isE2E || process.env.FM_E2E_SHOW === '1') win.show();
  });
  win.on('closed', () => {
    mainWindow = null;
  });
  win.loadURL(`${APP_ORIGIN}/index.html`);
  return win;
}

// ---------- IPC ----------
function serializeError(e) {
  if (e instanceof AuthError || e instanceof ApiError || e instanceof PrintError) {
    return { message: e.message, status: e.status || 0, code: e.code || '', counted: Boolean(e.counted), remaining: e.remaining ?? null };
  }
  console.error('[main] unexpected error:', e);
  return { message: 'Something went wrong. Please try again.', status: 0, code: 'internal' };
}

function isExpired(e) {
  return (e instanceof AuthError && ['expired', 'signed-out'].includes(e.code)) || (e instanceof ApiError && e.status === 401);
}

/** Register a handler that only answers our own UI and never throws across IPC. */
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    const frameUrl = (event.senderFrame && event.senderFrame.url) || '';
    if (!isAppUrl(frameUrl) || !mainWindow || event.sender !== mainWindow.webContents) {
      return { ok: false, error: { message: 'Not allowed.', code: 'forbidden' } };
    }
    try {
      return { ok: true, data: await fn(event, ...args) };
    } catch (e) {
      if (isExpired(e)) {
        auth.clear();
        event.sender.send('session:expired', { message: 'Your session expired. Please sign in again.' });
      }
      return { ok: false, error: serializeError(e) };
    }
  });
}

function registerIpc() {
  handle('app:info', () => ({
    version: app.getVersion(),
    apiHost: new URL(config.apiBase).host,
    platform: process.platform,
    isDev,
  }));
  handle('app:open', (_e, key) => {
    if (!LINK_KEYS.has(key) || !config.links[key]) throw new ApiError('Unknown link.');
    return shell.openExternal(config.links[key]);
  });

  handle('auth:status', () => auth.status());
  handle('auth:signIn', (_e, email, password) => auth.signIn(email, password));
  handle('auth:signOut', () => auth.signOut());

  handle('lib:get', () => api.library());
  handle('doc:open', async (_e, docId) => {
    if (!validDocId(docId)) throw new ApiError('Unknown document.', { status: 400 });
    const doc = await api.getDocument(docId);
    return { title: doc.title, remaining: doc.remaining, bytes: doc.bytes };
  });
  handle('print:allowance', (_e, docId) => api.printAllowance(docId));
  handle('printers:list', async () => ({ ...(await printers.list()), platform: process.platform }));
  handle('print:run', async (event, req) => {
    const docId = req && req.docId;
    const deviceName = req && req.deviceName;
    if (!validDocId(docId)) throw new ApiError('Unknown document.', { status: 400 });
    if (typeof deviceName !== 'string' || !deviceName || deviceName.length > 512) throw new PrintError('Choose a printer.', { code: 'printer' });
    if (printing) throw new PrintError('A print is already in progress.', { code: 'busy' });
    printing = true;
    try {
      return await runPrintJob({
        docId,
        deviceName,
        api,
        printers,
        BrowserWindow,
        config,
        dryRun: isE2E && process.env.FM_E2E_PRINT_DRYRUN === '1',
        onRendered: isE2E ? (win) => require('./e2e').capturePrintWindow(win) : undefined,
        onProgress: (stage) => {
          if (!event.sender.isDestroyed()) event.sender.send('print:progress', { stage });
        },
      });
    } finally {
      printing = false;
    }
  });
}

// ---------- lifecycle ----------
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);

  const uiSession = installSecurity({
    app,
    session,
    shell,
    isDev,
    siteOrigin: config.origin,
    onBlockedShortcut: (contents, tag) => contents.send('shortcut:blocked', { tag }),
  });
  handleAppProtocol(uiSession);

  const store = new TokenStore({ dir: app.getPath('userData'), safeStorage });
  auth = new Auth({ identityUrl: config.identityUrl, fetch: net.fetch.bind(net), store, timeoutMs: config.requestTimeoutMs });
  api = new Api({ apiUrl: config.apiUrl, auth, fetch: net.fetch.bind(net), timeoutMs: config.requestTimeoutMs, appVersion: app.getVersion() });

  let fakePrinters = null;
  if (!app.isPackaged && process.env.FM_FAKE_PRINTERS) {
    try {
      fakePrinters = JSON.parse(process.env.FM_FAKE_PRINTERS);
    } catch {
      fakePrinters = null;
    }
  }
  printers = new PrinterService({
    getPrinters: () => (mainWindow ? mainWindow.webContents.getPrintersAsync() : Promise.resolve([])),
    fakePrinters,
  });

  registerIpc();
  await auth.restore().catch(() => ({ signedIn: false }));
  mainWindow = createMainWindow();

  if (isE2E) require('./e2e').run({ app, mainWindow, printers, dir: process.env.FM_E2E_DIR });
});

app.on('window-all-closed', () => app.quit());
