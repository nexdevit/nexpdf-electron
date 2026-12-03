'use strict';
/**
 * Preload script for windows that sign or collaborate on documents: exposes `window.nexpdfSigning`
 * and `window.nexpdfSync`, whose calls run in the main process (register them there with
 * `handleSigning(ipcMain)` / `handleSync(ipcMain, { url })`). It needs only the `electron` module,
 * so it works in sandboxed, context-isolated windows:
 *
 *   new BrowserWindow({ webPreferences: { preload: require.resolve('@nexdevit/nexpdf-electron/preload') } });
 *
 *   const signed = await window.nexpdfSigning.signOnline(pdfBytes, p12Bytes, password, { level: 'B-LTA', tsaUrl });
 *
 *   const id = await window.nexpdfSync.open({ name: 'Ana' });
 *   const off = window.nexpdfSync.on((id, event, payload) => { … });   // remote, presence, status, …
 *
 * Every call takes and returns bytes (Uint8Array) or plain data; see signing.js and sync.js.
 */
const { contextBridge, ipcRenderer } = require('electron');

const CHANNEL = 'nexpdf:signing';
const CALLS = [
  'signOnline', 'prepareExternalSignature', 'externalSignatureData', 'completeExternalSignatureOnline', 'upgradeSignature',
  'timestampSignature', 'addLtvOnline', 'timestampDocument', 'verifySignatures',
];

contextBridge.exposeInMainWorld(
  'nexpdfSigning',
  Object.fromEntries(CALLS.map((call) => [call, (...args) => ipcRenderer.invoke(CHANNEL, call, args)])),
);

const SYNC_CHANNEL = 'nexpdf:sync';
const SYNC_EVENT_CHANNEL = 'nexpdf:sync:event';
const SYNC_CALLS = ['open', 'call', 'flush', 'setPresence', 'bytes', 'peers', 'status', 'reload', 'close'];

contextBridge.exposeInMainWorld('nexpdfSync', {
  ...Object.fromEntries(SYNC_CALLS.map((call) => [call, (...args) => ipcRenderer.invoke(SYNC_CHANNEL, call, args)])),
  /** Calls `handler(id, event, payload)` for every session's events; returns a function that stops. */
  on(handler) {
    const listener = (_event, id, name, payload) => handler(id, name, payload);
    ipcRenderer.on(SYNC_EVENT_CHANNEL, listener);
    return () => ipcRenderer.removeListener(SYNC_EVENT_CHANNEL, listener);
  },
});
