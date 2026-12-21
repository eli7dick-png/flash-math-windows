'use strict';

/*
 * One counted print:
 *   1. re-check the chosen device is a physical printer (fresh list)
 *   2. POST /api/print-document  -> server consumes a print and returns the stamped PDF
 *   3. render that PDF in a hidden, content-protected window (print.html)
 *   4. webContents.print({ silent: true, deviceName, copies: 1 })
 * Nothing is printed unless step 2 succeeded. Copies are fixed at 1.
 */

const path = require('node:path');
const { ipcMain } = require('electron');
const { APP_ORIGIN, secureWebPreferences } = require('./security');

const PRINT_PRELOAD = path.join(__dirname, '..', 'preload', 'print-preload.js');
const MICRONS_PER_POINT = 25400 / 72;

class PrintError extends Error {
  constructor(message, { code = '', counted = false, remaining = null } = {}) {
    super(message);
    this.name = 'PrintError';
    this.code = code;
    this.counted = counted;
    this.remaining = remaining;
  }
}

function waitForRender(win, timeoutMs) {
  return new Promise((resolve, reject) => {
    const wc = win.webContents;
    const timer = setTimeout(() => done(new Error('Preparing the pages took too long.')), timeoutMs);
    function onReady(e, info) {
      if (e.sender === wc) done(null, info);
    }
    function onFailed(e, msg) {
      if (e.sender === wc) done(new Error(String(msg || 'Could not prepare the pages.')));
    }
    function done(err, info) {
      clearTimeout(timer);
      ipcMain.removeListener('print:ready', onReady);
      ipcMain.removeListener('print:failed', onFailed);
      if (err) reject(err);
      else resolve(info || {});
    }
    ipcMain.on('print:ready', onReady);
    ipcMain.on('print:failed', onFailed);
    win.on('closed', () => done(new Error('The print window closed.')));
  });
}

function printSilently(wc, options) {
  return new Promise((resolve) => {
    wc.print(options, (success, failureReason) => resolve({ success, failureReason }));
  });
}

/**
 * @param {object} o
 * @param {string} o.docId
 * @param {string} o.deviceName
 * @param {import('./api').Api} o.api
 * @param {import('./printer-service').PrinterService} o.printers
 * @param {typeof import('electron').BrowserWindow} o.BrowserWindow
 * @param {object} o.config  loadConfig() result
 * @param {(stage:string)=>void} [o.onProgress]
 * @param {boolean} [o.dryRun]  dev/e2e only: render but do not call print()
 * @param {(win)=>Promise<void>} [o.onRendered] dev/e2e hook
 */
async function runPrintJob({ docId, deviceName, api, printers, BrowserWindow, config, onProgress = () => {}, dryRun = false, onRendered }) {
  onProgress('checking');
  const device = await printers.resolveDevice(deviceName);
  if (!device) {
    throw new PrintError('That printer is not available for licensed prints. Choose a physical printer.', { code: 'printer' });
  }

  onProgress('counting');
  const job = await api.printDocument(docId); // throws ApiError (limit, network, ...) before anything is counted client-side

  onProgress('rendering');
  const win = new BrowserWindow({
    show: false,
    width: 850,
    height: 1100,
    x: -20000,
    y: -20000,
    skipTaskbar: true,
    focusable: false,
    paintWhenInitiallyHidden: true,
    backgroundColor: '#ffffff',
    webPreferences: secureWebPreferences({ preload: PRINT_PRELOAD, isDev: false, extra: { backgroundThrottling: false } }),
  });
  win.setContentProtection(true);
  win.setMenu(null);

  try {
    const rendered = waitForRender(win, config.printReadyTimeoutMs);
    rendered.catch(() => {}); // handled below; avoid an unhandled rejection if loadURL throws first
    await win.loadURL(`${APP_ORIGIN}/print.html`); // resolves on did-finish-load
    win.webContents.send('print:document', { bytes: job.bytes, dpi: config.printDpi });
    const info = await rendered;

    if (onRendered) await onRendered(win, info);

    const w = Number(info.widthPt) || 612;
    const h = Number(info.heightPt) || 792;
    const landscape = w > h;
    const options = {
      silent: true,
      deviceName: device.name,
      copies: 1,
      printBackground: true,
      color: true,
      landscape,
      margins: { marginType: 'none' },
      pageSize: {
        width: Math.round(Math.min(w, h) * MICRONS_PER_POINT),
        height: Math.round(Math.max(w, h) * MICRONS_PER_POINT),
      },
    };

    if (dryRun) {
      return { ok: true, dryRun: true, pages: info.pages, remaining: job.remaining, allowed: job.allowed, printId: job.printId, options };
    }

    onProgress('printing');
    const { success, failureReason } = await printSilently(win.webContents, options);
    if (!success) {
      throw new PrintError(
        failureReason === 'cancelled'
          ? 'The print was cancelled after it was counted. Ask your administrator to restore it.'
          : `The printer reported a problem (${failureReason || 'unknown'}). This print was counted; ask your administrator to restore it if nothing came out.`,
        { code: 'spool', counted: true, remaining: job.remaining }
      );
    }
    return { ok: true, pages: info.pages, remaining: job.remaining, allowed: job.allowed, printId: job.printId };
  } catch (e) {
    if (e instanceof PrintError) throw e;
    throw new PrintError(`${e.message} This print was counted; ask your administrator to restore it.`, {
      code: 'render',
      counted: true,
      remaining: job.remaining,
    });
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

module.exports = { runPrintJob, PrintError, MICRONS_PER_POINT };
