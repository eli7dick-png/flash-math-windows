'use strict';

/*
 * Printer filtering. Pure functions (no Electron imports) so they can be unit
 * tested with `node --test`.
 *
 * Counted prints must land on paper, so every printer that can write a file
 * instead (PDF / XPS / OneNote / fax / image-capture drivers, or any queue
 * whose port is a file prompt) is hidden from the print dialog and refused by
 * the main process even if the renderer asks for it by name.
 *
 * Sources of information, all optional:
 *   - Electron's PrinterInfo: name, displayName, description, options{}.
 *     On Windows, options can include 'printer-location', 'printer-make-and-model'
 *     and 'system_driverinfo' (driver name); on Linux/macOS (CUPS) 'device-uri'.
 *   - Windows `Get-Printer` (PowerShell) details merged in by `mergeWindowsDetails`:
 *     DriverName, PortName, Type. Chromium does not expose the port, so this is
 *     how FILE:/PORTPROMPT:/nul ports are detected.
 */

// Matched (case-insensitively) against the printer name, display name,
// description and driver name.
const VIRTUAL_PATTERNS = [
  /microsoft\s*print\s*to\s*pdf/i,
  /microsoft\s*xps\s*document\s*writer/i,
  /send\s*to\s*onenote/i,
  /onenote/i,
  /\bfax\b/i,
  /adobe\s*pdf/i,
  /cute\s*pdf/i,
  /pdf\s*24/i,
  /\bdopdf\b/i,
  /foxit/i,
  /nitro/i,
  /bullzip/i,
  /pdf\s*creator/i,
  /nova\s*pdf/i,
  /snagit/i,
  /pdf/i, // catch-all: any queue with "PDF" in its name or driver
  /\bxps\b/i,
  /xps/i,
  /print\s*to\s*file/i,
  /image\s*writer/i,
  /document\s*writer/i,
  /cups-pdf/i,
  /save\s*as/i,
];

// Port names (Windows) / device URIs (CUPS) that write to a file or nowhere.
const FILE_PORT_PATTERNS = [
  /^file:?$/i, // FILE:
  /^file:/i, // file:///... device URIs, FILE: with suffix
  /^portprompt:?$/i, // PORTPROMPT: (prompts for a file name)
  /^nul:?$/i, // nul / NUL:
  /^cups-pdf:/i,
  /^pdf:/i,
  /^xps:/i,
  /^onenote/i, // nul: or "OneNote ..." ports
  /^shrfax:?/i, // Windows Fax port
  /\.(pdf|xps|oxps|prn|ps)$/i, // a port that is literally a file path
  /^[a-z]:\\/i, // C:\something (local file port)
];

function str(v) {
  return v == null ? '' : String(v);
}

/** Text fields that identify the queue/driver. */
function identityStrings(p) {
  const o = (p && p.options) || {};
  return [
    p.name,
    p.displayName,
    p.description,
    p.driverName,
    o['printer-make-and-model'],
    o.system_driverinfo,
    o.driverName,
    o['printer-info'],
  ]
    .map(str)
    .filter(Boolean);
}

/** Port / URI fields. */
function portStrings(p) {
  const o = (p && p.options) || {};
  return [p.portName, o.portName, o['port-name'], o['device-uri'], o['printer-uri-supported']]
    .map(str)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Why a printer is hidden, or null if it looks like a physical printer.
 * @returns {null|{reason:string, match:string}}
 */
function virtualReason(p) {
  if (!p || !str(p.name).trim()) return { reason: 'unnamed', match: '' };
  for (const s of identityStrings(p)) {
    for (const re of VIRTUAL_PATTERNS) {
      if (re.test(s)) return { reason: 'virtual-driver', match: s };
    }
  }
  for (const s of portStrings(p)) {
    for (const re of FILE_PORT_PATTERNS) {
      if (re.test(s)) return { reason: 'file-port', match: s };
    }
  }
  // Windows Get-Printer Type: 0 = Local, 1 = Connection. Nothing to block there,
  // but a "printer-location" that is a file path is a giveaway.
  const loc = str(p.options && p.options['printer-location']).trim();
  if (loc && FILE_PORT_PATTERNS.some((re) => re.test(loc))) return { reason: 'file-port', match: loc };
  return null;
}

function isVirtualPrinter(p) {
  return virtualReason(p) !== null;
}

/**
 * Merge Windows Get-Printer rows ({Name, DriverName, PortName, Type}) into
 * Electron PrinterInfo objects (matched by name, case-insensitive).
 */
function mergeWindowsDetails(printers, rows) {
  const list = Array.isArray(rows) ? rows : rows ? [rows] : [];
  const byName = new Map(list.filter((r) => r && r.Name).map((r) => [String(r.Name).toLowerCase(), r]));
  return printers.map((p) => {
    const r = byName.get(str(p.name).toLowerCase());
    if (!r) return p;
    return { ...p, driverName: p.driverName || r.DriverName || '', portName: p.portName || r.PortName || '' };
  });
}

/**
 * Split a printer list into the ones a counted print may use and the hidden ones.
 * The returned `allowed` entries are trimmed to what the renderer needs.
 */
function filterPrinters(printers) {
  const allowed = [];
  const hidden = [];
  for (const p of printers || []) {
    const why = virtualReason(p);
    if (why) {
      hidden.push({ name: str(p.name), displayName: str(p.displayName || p.name), reason: why.reason });
    } else {
      allowed.push({
        name: str(p.name),
        displayName: str(p.displayName || p.name),
        description: str(p.description),
        isDefault: Boolean(p.isDefault || (p.options && p.options.isDefault === 'true')),
        status: Number(p.status) || 0,
      });
    }
  }
  // Default printer first, then alphabetical.
  allowed.sort((a, b) => (b.isDefault - a.isDefault) || a.displayName.localeCompare(b.displayName));
  return { allowed, hidden };
}

/** True only if deviceName is one of the allowed (physical) printers. */
function isAllowedDevice(deviceName, printers) {
  if (typeof deviceName !== 'string' || !deviceName) return false;
  return filterPrinters(printers).allowed.some((p) => p.name === deviceName);
}

module.exports = {
  VIRTUAL_PATTERNS,
  FILE_PORT_PATTERNS,
  virtualReason,
  isVirtualPrinter,
  mergeWindowsDetails,
  filterPrinters,
  isAllowedDevice,
};
