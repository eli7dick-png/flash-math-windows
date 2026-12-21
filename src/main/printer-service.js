'use strict';

/*
 * Lists printers for the print dialog: Electron's getPrintersAsync(), enriched
 * on Windows with driver/port details from PowerShell Get-Printer (Chromium
 * does not expose the port, which is how FILE:/PORTPROMPT:/nul queues are
 * caught even if someone renames "Microsoft Print to PDF").
 */

const { execFile } = require('node:child_process');
const { filterPrinters, mergeWindowsDetails } = require('./printers');

const PS_COMMAND =
  'Get-Printer | Select-Object Name,DriverName,PortName,Type | ConvertTo-Json -Compress -Depth 2';

function queryWindowsPrinters({ timeoutMs = 8000 } = {}) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(null);
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_COMMAND],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) return resolve(null);
        try {
          resolve(JSON.parse(stdout));
        } catch {
          resolve(null);
        }
      }
    );
  });
}

class PrinterService {
  /**
   * @param {object} o
   * @param {() => Promise<object[]>} o.getPrinters  e.g. () => win.webContents.getPrintersAsync()
   * @param {object[]|null} [o.fakePrinters] dev/test only
   */
  constructor({ getPrinters, fakePrinters = null }) {
    this.getPrinters = getPrinters;
    this.fakePrinters = fakePrinters;
    this.winCache = { at: 0, rows: null };
  }

  async _windowsRows() {
    if (Date.now() - this.winCache.at < 30000) return this.winCache.rows;
    const rows = await queryWindowsPrinters();
    this.winCache = { at: Date.now(), rows };
    return rows;
  }

  /** Raw printer list with Windows details merged in. */
  async raw() {
    let printers = this.fakePrinters ? this.fakePrinters.slice() : await this.getPrinters();
    if (!this.fakePrinters) {
      const rows = await this._windowsRows();
      if (rows) printers = mergeWindowsDetails(printers, rows);
    }
    return printers;
  }

  /** { allowed, hiddenCount, hiddenNames } for the dialog. */
  async list() {
    const { allowed, hidden } = filterPrinters(await this.raw());
    return { allowed, hiddenCount: hidden.length, hiddenNames: hidden.map((h) => h.displayName) };
  }

  /** Fresh check at print time; never trusts the renderer's list. */
  async resolveDevice(deviceName) {
    const { allowed } = filterPrinters(await this.raw());
    return allowed.find((p) => p.name === deviceName) || null;
  }
}

module.exports = { PrinterService, queryWindowsPrinters, PS_COMMAND };
