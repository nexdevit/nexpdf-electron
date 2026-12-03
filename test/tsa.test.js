// setTsaCallback in the Electron main process (the Electron form of nexpdf_set_tsa_callback): the
// renderer's signing calls through the preload script and handleSigning, and withTsa() options for
// the main process's own Node.js SDK calls, time-stamped by the registered function against the
// mock PKI of nexpdf-crypto. Electron's IPC is replaced by an in-process stand-in that copies every
// argument and result with structuredClone, as Electron's IPC does.
//   NEXPDF_MOCK_PKI=<repo>/target/debug/examples/mock_pki_server node --test test/tsa.test.js
// Needs a licensed engine: NEXPDF_LICENSE (a `web` key for NEXPDF_APP_ID or `nexpdf-electron-test`)
// or the Node.js SDK built with `npm run build:test`.
const assert = require('node:assert/strict');
const Module = require('node:module');
const { after, before, test } = require('node:test');

const { documents, handleSigning, setTsaCallback, getTsaCallback, withTsa } = require('..');
const { licenseForTests, startMockPki } = require('../../nodejs/test/helpers.cjs');
const { pkcs12Of, tsaPoster } = require('../../nodejs/test/signing-suite.cjs');

const api = documents();
let pki;

function fakeElectron() {
  const handlers = new Map();
  const exposed = {};
  const ipcMain = {
    handle: (channel, fn) => handlers.set(channel, fn),
    removeHandler: (channel) => handlers.delete(channel),
  };
  const ipcRenderer = {
    invoke: async (channel, ...args) => {
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`No handler registered for '${channel}'`);
      return structuredClone(await fn({ sender: {} }, ...structuredClone(args)));
    },
    on() {},
    removeListener() {},
  };
  const contextBridge = { exposeInMainWorld: (key, value) => { exposed[key] = value; } };
  return { ipcMain, ipcRenderer, contextBridge, exposed };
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

test('setTsaCallback takes a function or null', () => {
  assert.throws(() => setTsaCallback('http://tsa'), /takes a function/);
  const f = async () => new Uint8Array([1]);
  setTsaCallback(f);
  assert.equal(getTsaCallback(), f);
  assert.equal(withTsa({ level: 'B-T' }).tsa, f);
  assert.equal(withTsa({ tsaUrl: 'http://x' }).tsa, undefined, 'a TSA URL wins');
  setTsaCallback(null);
  assert.equal(getTsaCallback(), null);
  assert.equal(withTsa({}).tsa, undefined);
});

if (!licenseForTests(api.wasm, api.activateLicense, process.env.NEXPDF_APP_ID || 'nexpdf-electron-test')) {
  test('TSA callback', { skip: 'unlicensed: set NEXPDF_LICENSE or build sdks/nodejs with `npm run build:test`' }, () => {});
} else {
  before(async () => { pki = await startMockPki(); });
  after(() => { setTsaCallback(null); pki?.close(); });

  test('renderer: B-T and a document time-stamp through the registered callback', async () => {
    const tsa = tsaPoster(pki.tsaUrl);
    setTsaCallback(tsa.fn);
    const electron = fakeElectron();
    const remove = handleSigning(electron.ipcMain);
    loadPreload(electron);
    const signing = electron.exposed.nexpdfSigning;
    try {
      const pdf = api.PdfDocument.fromHtml('<p>Carimbo pela função</p>').toBytes();
      const p12 = pkcs12Of(pki.signers[0], 'segredo');
      const signed = await signing.signOnline(pdf, p12, 'segredo', { level: 'B-T' });
      assert.equal(tsa.calls, 1, 'the callback answered the signature time-stamp');
      const [sig] = await signing.verifySignatures(signed);
      assert.equal(sig.timestamp, true);
      assert.equal(sig.timestamp_ok, true);

      const stamped = await signing.timestampDocument(signed, {});
      assert.equal(tsa.calls, 2);
      const v = await signing.verifySignatures(stamped);
      assert.ok(v.some((s) => s.document_timestamp === true), 'document time-stamp');

      // The renderer's TSA URL wins over the callback (as tsa_url does in the native SDKs).
      const viaUrl = await signing.timestampDocument(signed, { tsaUrl: pki.tsaUrl });
      assert.equal(tsa.calls, 2, 'the callback was not used');
      assert.ok((await signing.verifySignatures(viaUrl)).some((s) => s.document_timestamp === true));
    } finally {
      remove();
    }
  });

  test('handleSigning options.tsa wins over the registered callback', async () => {
    const registered = tsaPoster(pki.tsaUrl);
    const own = tsaPoster(pki.tsaUrl);
    setTsaCallback(registered.fn);
    const electron = fakeElectron();
    const remove = handleSigning(electron.ipcMain, { tsa: own.fn });
    loadPreload(electron);
    try {
      const pdf = api.PdfDocument.fromHtml('<p>Outra autoridade</p>').toBytes();
      const p12 = pkcs12Of(pki.signers[0], 'segredo');
      await electron.exposed.nexpdfSigning.signOnline(pdf, p12, 'segredo', { level: 'B-T' });
      assert.equal(own.calls, 1);
      assert.equal(registered.calls, 0);
    } finally {
      remove();
    }
  });

  test('main process: withTsa() for the Node.js SDK calls', async () => {
    const tsa = tsaPoster(pki.tsaUrl);
    setTsaCallback(tsa.fn);
    const doc = api.PdfDocument.fromHtml('<p>Processo principal</p>');
    try {
      const signed = await doc.signOnline(pkcs12Of(pki.signers[0], 'segredo'), 'segredo', withTsa({ level: 'B-T' }));
      assert.equal(tsa.calls, 1);
      assert.equal(api.verifySignatures(signed)[0].timestamp_ok, true);
      const stamped = await api.timestampDocument(signed, withTsa());
      assert.equal(tsa.calls, 2);
      assert.ok(api.verifySignatures(stamped).some((s) => s.document_timestamp === true));
    } finally {
      doc.close();
    }
  });

  test('a failing or empty callback fails the call; without one B-T needs a TSA', async () => {
    const electron = fakeElectron();
    const remove = handleSigning(electron.ipcMain);
    loadPreload(electron);
    const signing = electron.exposed.nexpdfSigning;
    try {
      const pdf = api.PdfDocument.fromHtml('<p>Falha</p>').toBytes();
      const p12 = pkcs12Of(pki.signers[0], 'segredo');
      setTsaCallback(async () => { throw new Error('TSA down'); });
      await assert.rejects(signing.signOnline(pdf, p12, 'segredo', { level: 'B-T' }), /TSA callback failed: TSA down/);
      setTsaCallback(() => new Uint8Array(0));
      await assert.rejects(signing.signOnline(pdf, p12, 'segredo', { level: 'B-T' }), /TSA callback failed/);
      setTsaCallback(null);
      await assert.rejects(signing.signOnline(pdf, p12, 'segredo', { level: 'B-T' }), /needs tsaUrl/);
    } finally {
      remove();
    }
  });
}
