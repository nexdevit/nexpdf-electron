// The Electron sync client (sync.js) in the main process, with the real engine (the Node.js SDK's
// WebAssembly build) against a running NexPDF WebViewer server: openSync sessions over WebSocket and
// SSE, and a renderer session through the preload script and handleSync. Electron's IPC is replaced
// by an in-process stand-in that copies every argument and result with structuredClone and delivers
// `event.sender.send` messages to the renderer's listeners, as Electron does.
//   scripts/sync-e2e.sh electron   (sets NEXPDF_SYNC_E2E_URL; skipped without it)
// Needs a licensed engine: NEXPDF_LICENSE (a `web` key for NEXPDF_APP_ID or `nexpdf-electron-test`)
// or the Node.js SDK built with `npm run build:test`.
const assert = require('node:assert/strict');
const Module = require('node:module');
const { test } = require('node:test');

const { documents, openSync, handleSync } = require('..');
const { licenseForTests } = require('../../nodejs/test/helpers.cjs');

const url = process.env.NEXPDF_SYNC_E2E_URL;
const api = documents();

const until = async (cond, what) => {
  for (let i = 0; i < 1000; i++) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`timed out waiting for ${what}`);
};

/** ipcMain / ipcRenderer / contextBridge stand-ins for one window, and what the preload exposed. */
function fakeElectron() {
  const handlers = new Map();
  const listeners = new Map();
  const exposed = {};
  const destroyed = [];
  const sender = {
    send: (channel, ...args) => {
      const copy = structuredClone(args);
      for (const l of listeners.get(channel) ?? []) l({}, ...copy);
    },
    isDestroyed: () => false,
    once: (name, fn) => { if (name === 'destroyed') destroyed.push(fn); },
  };
  const ipcMain = {
    handle: (channel, fn) => handlers.set(channel, fn),
    removeHandler: (channel) => handlers.delete(channel),
  };
  const ipcRenderer = {
    invoke: async (channel, ...args) => {
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`No handler registered for '${channel}'`);
      return structuredClone(await fn({ sender }, ...structuredClone(args)));
    },
    on: (channel, fn) => listeners.set(channel, [...(listeners.get(channel) ?? []), fn]),
    removeListener: (channel, fn) => listeners.set(channel, (listeners.get(channel) ?? []).filter((l) => l !== fn)),
  };
  const contextBridge = { exposeInMainWorld: (key, value) => { exposed[key] = value; } };
  return { ipcMain, ipcRenderer, contextBridge, exposed, closeWindow: () => destroyed.forEach((f) => f()) };
}

function loadPreload(electron) {
  const load = Module._load;
  Module._load = function (request, ...rest) {
    return request === 'electron' ? electron : load.call(this, request, ...rest);
  };
  try {
    const file = require.resolve('../preload.js');
    delete require.cache[file];
    require(file);
  } finally {
    Module._load = load;
  }
}

const annotations = (raw, page = 0) => JSON.parse(raw.annotationsJson(page));
const hasAnnotation = (raw, contents) => annotations(raw).some((a) => a.contents === contents);

test('openSync and handleSync check their options', async () => {
  await assert.rejects(openSync({}), /needs options.url/);
  assert.throws(() => handleSync({ handle() {}, removeHandler() {} }, {}), /needs options.url/);
});

const licensed = licenseForTests(api.wasm, api.activateLicense, process.env.NEXPDF_APP_ID || 'nexpdf-electron-test');
const skip = !url ? 'set NEXPDF_SYNC_E2E_URL (scripts/sync-e2e.sh electron)' : !licensed ? 'unlicensed: set NEXPDF_LICENSE or build sdks/nodejs with `npm run build:test`' : false;

test('main process: two openSync sessions exchange edits through a real server', { skip }, async () => {
  const a = await openSync({ url, clientId: 'electron-a', name: 'A', flushInterval: 0 });
  const b = await openSync({ url, clientId: 'electron-b', name: 'B', flushInterval: 0, transport: 'sse' });
  try {
    assert.equal(a.sync.transport, 'websocket');
    assert.equal(b.sync.transport, 'sse');
    const pages = a.doc.raw.pageCount();
    assert.equal(b.doc.raw.pageCount(), pages, 'both start from the server copy');

    let remote = 0;
    b.sync.on('remote', () => { remote += 1; });
    assert.ok(a.doc.raw.addAnnotation(0, 'Square', '#FF0000', 1, 'from electron', 50, 50, 150, 120) > 0, 'annotate');
    assert.equal(a.doc.raw.addBlankPage(), 1, 'add page');
    const pushed = await a.sync.flush();
    assert.deepEqual(pushed.errors, []);
    await until(() => hasAnnotation(b.doc.raw, 'from electron') && b.doc.raw.pageCount() === pages + 1, 'B gets A\'s edits');
    assert.ok(remote > 0, 'remote event');

    // B (over POST) deletes the page again; A follows over its socket.
    assert.equal(b.doc.raw.deletePage(pages), 1);
    await b.sync.flush();
    await until(() => a.doc.raw.pageCount() === pages, 'A lost the page');

    await b.sync.setPresence({ page: 0, cursor: { x: 10, y: 20 } });
    await until(() => a.sync.peers.some((p) => p.client === 'electron-b' && p.cursor && p.cursor.y === 20), 'A sees B');
  } finally {
    a.close();
    b.close();
  }
  assert.equal(a.sync.status, 'closed');
});

test('renderer: a session through the preload script and handleSync', { skip }, async () => {
  const electron = fakeElectron();
  // The main process fixes the server; the renderer cannot point it elsewhere.
  const remove = handleSync(electron.ipcMain, { url, flushInterval: 0 });
  loadPreload(electron);
  const nexSync = electron.exposed.nexpdfSync;
  assert.ok(nexSync, 'window.nexpdfSync');
  assert.ok(electron.exposed.nexpdfSigning, 'the signing calls are still exposed');
  const events = [];
  const off = nexSync.on((id, event, payload) => events.push({ id, event, payload }));
  const peer = await openSync({ url, clientId: 'electron-main', name: 'Main', flushInterval: 0 });
  try {
    const id = await nexSync.open({ name: 'Renderer', clientId: 'electron-renderer', url: 'http://127.0.0.1:9/ignored' });
    assert.equal(typeof id, 'number');
    assert.equal(await nexSync.status(id), 'online');

    const num = await nexSync.call(id, 'addAnnotation', [0, 'Square', '#00FF00', 1, 'from the renderer', 60, 60, 160, 130]);
    assert.ok(num > 0, 'annotation added in the main process');
    const pushed = await nexSync.flush(id);
    assert.deepEqual(pushed.errors, []);
    assert.ok(events.some((e) => e.id === id && e.event === 'pushed'), 'pushed event reached the renderer');
    await until(() => hasAnnotation(peer.doc.raw, 'from the renderer'), 'the main-process peer gets the renderer edit');

    // The peer edits; the renderer gets a `remote` event and the change is in its document.
    peer.doc.raw.addAnnotation(0, 'Square', '#0000FF', 1, 'from the peer', 70, 70, 170, 140);
    await peer.sync.flush();
    const rendererHas = async (contents) => {
      const bytes = await nexSync.bytes(id);
      assert.ok(bytes instanceof Uint8Array && bytes.length > 100);
      const copy = api.PdfDocument.fromBytes(bytes);
      try {
        return hasAnnotation(copy.raw, contents);
      } finally {
        copy.close();
      }
    };
    await until(() => rendererHas('from the peer'), 'the renderer document has the peer edit');
    assert.ok(events.some((e) => e.id === id && e.event === 'remote'), 'remote event in the renderer');

    await nexSync.setPresence(id, { page: 0, cursor: { x: 1, y: 2 } });
    await until(() => peer.sync.peers.some((p) => p.client === 'electron-renderer' && p.name === 'Renderer'), 'presence of the renderer');

    await assert.rejects(nexSync.call(id, 'free', []), /unknown document method/);
    await assert.rejects(nexSync.call(id, '__proto__', []), /unknown document method/);
    await assert.rejects(nexSync.flush(id + 100), /no sync session/);
    await assert.rejects(electron.ipcRenderer.invoke('nexpdf:sync', 'eval', []), /unknown sync call/);

    assert.equal(await nexSync.close(id), true);
    await assert.rejects(nexSync.status(id), /no sync session/);

    // A second session closes with its window.
    const id2 = await nexSync.open({ name: 'Second' });
    electron.closeWindow();
    await assert.rejects(nexSync.status(id2), /no sync session/);
  } finally {
    off();
    remove();
    peer.close();
  }
});
