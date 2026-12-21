'use strict';

// Preload for the hidden print window: receives the stamped PDF from the main
// process and reports back when every page is laid out.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('printBridge', {
  onDocument: (fn) => ipcRenderer.once('print:document', (_e, payload) => fn(payload)),
  ready: (info) => ipcRenderer.send('print:ready', info),
  failed: (message) => ipcRenderer.send('print:failed', String(message || '')),
});
