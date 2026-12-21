'use strict';

// The renderer's only door to the main process. Sandboxed preload: just
// contextBridge + ipcRenderer. No tokens, URLs or Node APIs are exposed.
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

function on(channel, fn) {
  const listener = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('fm', {
  appInfo: () => invoke('app:info'),
  open: (linkKey) => invoke('app:open', String(linkKey)),
  auth: {
    status: () => invoke('auth:status'),
    signIn: (email, password) => invoke('auth:signIn', String(email || ''), String(password || '')),
    signOut: () => invoke('auth:signOut'),
  },
  library: () => invoke('lib:get'),
  openDocument: (docId) => invoke('doc:open', String(docId)),
  printAllowance: (docId) => invoke('print:allowance', String(docId)),
  listPrinters: () => invoke('printers:list'),
  print: (docId, deviceName) => invoke('print:run', { docId: String(docId), deviceName: String(deviceName) }),
  onSessionExpired: (fn) => on('session:expired', fn),
  onBlockedShortcut: (fn) => on('shortcut:blocked', fn),
  onPrintProgress: (fn) => on('print:progress', fn),
});
