'use strict';
/**
 * Real-time collaboration (NexPDF Sync) for Electron, in the main process: the Node.js SDK's sync
 * client (`@nexdevit/nexpdf-node/sync`, the same client as `@nexdevit/nexpdf-web/sync`) over the
 * in-process document API (`documents()`), so the main process's network access and the engine are
 * used and nothing runs in the renderer.
 *
 * Main process only:
 *   const { openSync } = require('@nexdevit/nexpdf-electron');
 *   const session = await openSync({ url: 'https://pdf.example.com/s/abc', token, name: 'Ana' });
 *   session.sync.on('remote', () => redraw(session.doc));
 *   session.doc.raw.addAnnotation(…); await session.sync.flush();
 *
 * From a sandboxed renderer, through the preload script (`window.nexpdfSync`):
 *   // main.js
 *   handleSync(ipcMain, { url: 'https://pdf.example.com/s/abc', token });
 *   new BrowserWindow({ webPreferences: { preload: require.resolve('@nexdevit/nexpdf-electron/preload') } });
 *   // renderer
 *   const id = await window.nexpdfSync.open({ name: 'Ana' });
 *   window.nexpdfSync.on((id, event, payload) => { if (event === 'remote') redraw(); });
 *   await window.nexpdfSync.call(id, 'addAnnotation', [0, 'Highlight', 72, 700, 200, 720, 'Olá', '#ffcc00']);
 *   await window.nexpdfSync.flush(id);
 *   const pdf = await window.nexpdfSync.bytes(id);
 *
 * The server URL and the token are the main process's (handleSync options); a renderer may only set
 * its display name, colour and transport.
 */
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { documents } = require('./document');

const CHANNEL = 'nexpdf:sync';
const EVENT_CHANNEL = 'nexpdf:sync:event';
const EVENTS = ['remote', 'pushed', 'conflict', 'presence', 'status', 'reload', 'error'];

let syncModule = null;

/**
 * Loads the Node.js SDK's sync client (an ES module) once: the installed `@nexdevit/nexpdf-node/sync`,
 * then the copy in this repository. Resolves to the module (`NexPdfSync`, `SseParser`).
 */
function loadSync() {
  if (!syncModule) {
    syncModule = (async () => {
      const errors = [];
      for (const id of ['@nexdevit/nexpdf-node/sync', pathToFileURL(path.join(__dirname, '..', 'nodejs', 'sync.mjs')).href]) {
        try {
          return await import(id);
        } catch (e) {
          if (e.code !== 'ERR_MODULE_NOT_FOUND' && e.code !== 'MODULE_NOT_FOUND' && e.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw e;
          errors.push(`${id}: ${e.message.split('\n')[0]}`);
        }
      }
      throw new Error(`NexPDF sync client not found: install @nexdevit/nexpdf-node (same version as this package).\n  ${errors.join('\n  ')}`);
    })();
    syncModule.catch(() => { syncModule = null; });
  }
  return syncModule;
}

/**
 * Opens a synchronised document in the main process. `options` are the sync client's
 * (`url`, `token`, `name`, `color`, `clientId`, `transport`, `flushInterval`, `fetch`, …) plus
 * `document`: the starting PDF (bytes, or an open PdfDocument); without it the server's current
 * copy is downloaded first (the usual start). Resolves to `{ doc, sync, close }` once connected;
 * `close()` stops syncing and frees the document it opened.
 */
async function openSync(options = {}) {
  if (!options.url) throw new Error('NexPDF: openSync needs options.url (the server or session URL)');
  const { NexPdfSync } = await loadSync();
  const api = documents();
  const { document: start, ...syncOptions } = options;
  let doc;
  let owned = false;
  let sync;
  if (start && typeof start === 'object' && start.raw) {
    doc = start;
    sync = new NexPdfSync(doc, syncOptions);
  } else {
    // A first client on a stub engine downloads the server's copy (and its sequence number).
    const probe = new NexPdfSync({ syncSetClientId() { return 1; }, syncExportLocalJson() { return '{"changes":[]}'; }, syncApplyJson() { return '{"ok":true}'; } }, syncOptions);
    const bytes = start ? new Uint8Array(start) : await probe.downloadDocument();
    doc = api.PdfDocument.fromBytes(bytes);
    owned = true;
    sync = new NexPdfSync(doc, { ...syncOptions, since: syncOptions.since ?? probe.seq });
  }
  try {
    await sync.connect();
  } catch (e) {
    sync.close();
    if (owned) doc.close();
    throw e;
  }
  return {
    doc,
    sync,
    close() {
      sync.close();
      if (owned) doc.close();
    },
  };
}

/** Option keys a renderer may set (no url / token / fetch: the main process owns the network). */
const RENDERER_OPTIONS = new Set(['name', 'color', 'clientId', 'transport', 'flushInterval']);

/** Whether `name` is a document method a renderer may call on its own synchronised document. */
const callable = (raw, name) => typeof name === 'string' && /^[a-z][A-Za-z0-9]*$/.test(name) && name !== 'free' && name !== 'constructor' && typeof raw[name] === 'function';

/**
 * Answers `window.nexpdfSync` calls (from the preload script) in the main process. `options` are
 * the sync client options every session of the renderer gets (`url` is required; `token`, `fetch`,
 * `name`, …); events go back to the window that opened the session on the `nexpdf:sync:event`
 * channel as `(id, event, payload)`. Sessions close with their window. Returns a function that
 * removes the handler and closes every session.
 */
function handleSync(ipcMain, options = {}) {
  if (!options.url) throw new Error('NexPDF: handleSync needs options.url (the server or session URL)');
  const sessions = new Map();
  let next = 1;
  const sessionOf = (event, id) => {
    const s = sessions.get(id);
    if (!s || s.sender !== event.sender) throw new Error(`NexPDF: no sync session ${JSON.stringify(id)}`);
    return s;
  };
  const closeSession = (id) => {
    const s = sessions.get(id);
    if (!s) return;
    sessions.delete(id);
    for (const off of s.offs) off();
    s.session.close();
  };
  const CALLS = {
    async open(event, given = {}, documentBytes) {
      const extra = Object.fromEntries(Object.entries(given && typeof given === 'object' ? given : {}).filter(([k]) => RENDERER_OPTIONS.has(k)));
      const session = await openSync({ ...options, ...extra, url: options.url, document: documentBytes ?? undefined });
      const id = next++;
      const send = (name, payload) => {
        try {
          if (!event.sender.isDestroyed || !event.sender.isDestroyed()) event.sender.send(EVENT_CHANNEL, id, name, payload);
        } catch {
          // the window is gone
        }
      };
      const offs = EVENTS.map((name) => session.sync.on(name, (payload) => send(name, name === 'error' ? String((payload && payload.message) || payload) : payload)));
      sessions.set(id, { session, sender: event.sender, offs });
      if (typeof event.sender.once === 'function') event.sender.once('destroyed', () => closeSession(id));
      return id;
    },
    call(event, id, method, args) {
      const { session } = sessionOf(event, id);
      const raw = session.doc.raw;
      if (!callable(raw, method)) throw new Error(`NexPDF: unknown document method ${JSON.stringify(method)}`);
      return raw[method](...(Array.isArray(args) ? args : []));
    },
    flush: (event, id) => sessionOf(event, id).session.sync.flush(),
    setPresence: (event, id, presence) => sessionOf(event, id).session.sync.setPresence(presence || {}),
    bytes: (event, id) => sessionOf(event, id).session.doc.toBytes(),
    peers: (event, id) => sessionOf(event, id).session.sync.peers,
    status: (event, id) => sessionOf(event, id).session.sync.status,
    /** Reopens the server's copy (after a `reload` event); pending local edits are dropped. */
    async reload(event, id) {
      const { session } = sessionOf(event, id);
      const bytes = await session.sync.downloadDocument();
      const doc = documents().PdfDocument.fromBytes(bytes);
      const old = session.doc;
      session.sync.attach(doc);
      session.doc = doc;
      old.close();
      return session.sync.seq;
    },
    close(event, id) {
      sessionOf(event, id);
      closeSession(id);
      return true;
    },
  };
  ipcMain.handle(CHANNEL, (event, call, args) => {
    const fn = Object.prototype.hasOwnProperty.call(CALLS, call) ? CALLS[call] : null;
    if (!fn) throw new Error(`NexPDF: unknown sync call ${JSON.stringify(call)}`);
    return fn(event, ...(Array.isArray(args) ? args : []));
  });
  return () => {
    ipcMain.removeHandler(CHANNEL);
    for (const id of [...sessions.keys()]) closeSession(id);
  };
}

module.exports = { openSync, handleSync, loadSync, SYNC_CHANNEL: CHANNEL, SYNC_EVENT_CHANNEL: EVENT_CHANNEL, SYNC_CALLS: ['open', 'call', 'flush', 'setPresence', 'bytes', 'peers', 'status', 'reload', 'close'] };
