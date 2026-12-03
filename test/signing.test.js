// B-T, B-LT and B-LTA from Electron: in the main process (documents()) and from a renderer through
// the preload script and handleSigning, against the mock PKI of nexpdf-crypto on 127.0.0.1.
// Electron itself is replaced by an in-process IPC stand-in that copies every argument and result
// with structuredClone, as Electron's IPC does.
//   node --test test/signing.test.js
// Needs a licensed engine: NEXPDF_LICENSE (a `web` key for NEXPDF_APP_ID or
// `nexpdf-electron-test`) or the Node.js SDK built with `npm run build:test`.
const assert = require('node:assert/strict');
const Module = require('node:module');
const { after, before, test } = require('node:test');

const { documents, handleSigning } = require('..');
const { licenseForTests, startMockPki } = require('../../nodejs/test/helpers.cjs');
const { signingSuite, pkcs12Of } = require('../../nodejs/test/signing-suite.cjs');

const api = documents();
let pki;

/** ipcMain / ipcRenderer / contextBridge stand-ins, and what the preload script exposed. */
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
  };
  const contextBridge = { exposeInMainWorld: (key, value) => { exposed[key] = value; } };
  return { ipcMain, ipcRenderer, contextBridge, exposed };
}

/** Runs preload.js with `require('electron')` answered by the stand-in. */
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

if (!licenseForTests(api.wasm, api.activateLicense, process.env.NEXPDF_APP_ID || 'nexpdf-electron-test')) {
  test('online signing', { skip: 'unlicensed: set NEXPDF_LICENSE or build sdks/nodejs with `npm run build:test`' }, () => {});
} else {
  before(async () => { pki = await startMockPki(); });
  after(() => pki?.close());

  // Main process: the same suite as the Node.js SDK.
  signingSuite(test, () => api, () => pki);

  test('renderer: B-LTA through the preload script and handleSigning', async () => {
    const electron = fakeElectron();
    const remove = handleSigning(electron.ipcMain, { tsaUrl: pki.tsaUrl });
    loadPreload(electron);
    const signing = electron.exposed.nexpdfSigning;
    assert.ok(signing, 'window.nexpdfSigning');

    const pdf = api.PdfDocument.fromHtml('<p>Assinado na janela</p>').toBytes();
    const p12 = pkcs12Of(pki.signers.find((s) => !s.ocsp), 'segredo');
    // The renderer names another TSA: the main process keeps its own.
    const signed = await signing.signOnline(pdf, p12, 'segredo', { level: 'B-LTA', tsaUrl: 'http://127.0.0.1:9/nope', fetch: 'ignored' });
    const [sig, ts] = await signing.verifySignatures(signed);
    assert.equal(sig.pades_level, 'B-LTA');
    assert.equal(sig.revocation, 'good');
    assert.equal(ts.document_timestamp, true);

    // External signing from the renderer: prepare, sign elsewhere, complete at B-LT.
    const crypto = require('node:crypto');
    const signer = pki.signers.find((s) => s.ocsp);
    const prepared = await signing.prepareExternalSignature(pdf, signer.certPem, { name: 'Ana' });
    const key = crypto.createPrivateKey({ key: signer.key, format: 'der', type: 'pkcs8' });
    const signature = crypto.sign('sha256', await signing.externalSignatureData(prepared, signer.certPem), key);
    const blt = await signing.completeExternalSignatureOnline(prepared, signer.certPem, new Uint8Array(signature), { algorithm: 'ecdsa', level: 'B-LT' });
    assert.equal((await signing.verifySignatures(blt))[0].pades_level, 'B-LT');

    await assert.rejects(electron.ipcRenderer.invoke('nexpdf:signing', 'constructor', []), /unknown signing call/);
    remove();
    await assert.rejects(signing.verifySignatures(signed), /No handler/);
  });
}
