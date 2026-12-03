# NexPDF for Electron (`@nexdevit/nexpdf-electron`)

> This repository holds the open-source (MIT) bindings and viewer components of **NexPDF**, a commercial PDF SDK.
> The NexPDF engine it calls is proprietary and distributed separately as binaries; viewing works
> without a key, and every other feature needs a NexPDF license key. The engine for each release is
> attached to this repository's [Releases](../../releases). Synced from the NexPDF source tree at
> commit `b61e37f`.


The complete NexPDF reader and editor in a desktop window. The engine runs as a native helper process on a random loopback port (`127.0.0.1` only), and a `BrowserWindow` shows the same UI as the web viewer: annotations, forms, signatures, redaction, page organiser, assistant and comments.

```js
const { app } = require('electron');
const { openPdfWindow } = require('@nexdevit/nexpdf-electron');

app.whenReady().then(async () => {
  const pdf = await openPdfWindow({
    file: '/path/to/contract.pdf',
    license: '/path/to/nexpdf_license.xml',
    config: { modeConfig: { availableModes: ['viewer', 'annotations'] }, globalConfig: { language: 'pt' } },
  });
  // Later: await pdf.save('/path/to/out.pdf');  const bytes = await pdf.bytes();
});
app.on('window-all-closed', () => app.quit());
```

- **File menu:** `openPdfWindow` installs File ▸ Open… and Save As… (pass `menu: false` to keep your own).
- **Security:** the window runs with `contextIsolation`, `sandbox` and no Node integration. It cannot navigate away from the engine, and other links open in the user's browser.
- **Lower level:** `startEngine()`, `openDocument()` and `documentBytes()` drive the engine without a window, for example for batch work in the main process.

## Document API in the main process

`documents()` gives the in-process document API, without a window or helper process: the Node.js SDK (`@nexdevit/nexpdf-node`), whose WebAssembly engine runs wherever Electron does.

```js
const { documents, openDocumentFile } = require('@nexdevit/nexpdf-electron');
const nex = documents();
nex.activateLicense(fs.readFileSync('license.xml', 'utf8'), 'com.acme.reader');  // a key for platform `web`
const doc = await openDocumentFile('/path/to/in.pdf', { password });   // or bytes; also Office, EPUB, CBZ…
const png = doc.render(0, { dpi: 110 });
const hits = doc.search('contract');
doc.addAnnotation({ page: 0, kind: 'Highlight', rect: [72, 700, 300, 720] });
doc.fillField('name', 'Ana');
await doc.save('/path/to/out.pdf');
```

Viewing (open, render, text, search, reading annotations) needs no license. A missing or wrong password rejects with `passwordRequired` / `wrongPassword`, as `openDocument` does.

### Signing levels B-T, B-LT, B-LTA

In the main process, `documents()` signs at every level (`await doc.signOnline(p12, password, { level: 'B-LTA', tsaUrl })`, `completeExternalSignatureOnline`, `timestampSignature`, `addLtvOnline`, `timestampDocument`), with the main process's network. A renderer asks the main process through the preload script:

```js
// main
const { handleSigning } = require('@nexdevit/nexpdf-electron');
handleSigning(ipcMain, { tsaUrl: 'https://timestamp.digicert.com' });   // tsaUrl fixed here; renderers cannot change it
new BrowserWindow({ webPreferences: { preload: require.resolve('@nexdevit/nexpdf-electron/preload'), sandbox: true, contextIsolation: true } });

// renderer
const signed = await window.nexpdfSigning.signOnline(pdfBytes, p12Bytes, password, { level: 'B-LTA', reason: 'Approval' });
```

`window.nexpdfSigning` also has `prepareExternalSignature`, `externalSignatureData`, `completeExternalSignatureOnline`, `upgradeSignature`, `timestampSignature`, `addLtvOnline`, `timestampDocument` and `verifySignatures`; documents travel as bytes.

**Who picks the time-stamp authority.** The main process POSTs to it with its own network, so a compromised renderer must not choose the URL (it could aim the main process at an internal address, or collect the credential in `options.headers`). `tsaUrl` in `handleSigning` pins it, and `headers` (proxy / authentication) are sent only there. Without `tsaUrl`, a renderer that names a `tsaUrl` is refused with an error unless the host opts in with `allowRendererTsaUrl`: an array of allowed origins or host names (`['https://tsa.example.com']`; `headers` go to those, the host having named them), or `true` for any `http(s)` URL (no `headers` are sent, and the renderer can make the main process contact any address: prefer the list). URLs with credentials or other schemes are always refused. *(Changed in 1.1: before, an unpinned renderer's URL was used and received the host's `headers`.)*

#### Time-stamp authority callback

Instead of a TSA URL, the main process can get the time-stamps itself (the Electron form of `nexpdf_set_tsa_callback`): a function from the DER RFC 3161 request to the DER response, registered once and used by every `handleSigning` call that needs a time-stamp and names no TSA URL (a `tsaUrl` always wins). For the main process's own calls, `withTsa(options)` adds it:

```js
const { setTsaCallback, withTsa, handleSigning } = require('@nexdevit/nexpdf-electron');
setTsaCallback(async (request) => new Uint8Array(await (await fetch(tsaUrl, { method: 'POST', headers: { 'Content-Type': 'application/timestamp-query' }, body: request })).arrayBuffer()));
handleSigning(ipcMain);                                                      // renderers' B-T / B-LTA use the callback
const signed = await doc.signOnline(p12, password, withTsa({ level: 'B-T' })); // main process
setTsaCallback(null);                                                        // unregister
```

A throw or an empty answer fails the call with "TSA callback failed". `handleSigning(ipcMain, { tsa })` sets a function for that handler only.

## Collaboration sync

The Node.js SDK's sync client (`@nexdevit/nexpdf-node/sync`) runs in the main process over the in-process engine, against a NexPDF WebViewer server (`/api/sync/*`, WebSocket with SSE fallback):

```js
const { openSync, handleSync } = require('@nexdevit/nexpdf-electron');
// main process: starts from the server's copy (or `document: bytes`)
const session = await openSync({ url: 'https://pdf.example.com/s/abc', token, name: 'Ana' });
session.sync.on('remote', () => redraw(session.doc));
session.doc.raw.addAnnotation(0, 'Square', '#FF0000', 1, 'Olá', 50, 50, 150, 120);
await session.sync.flush();
session.close();

// renderer, through the preload script; url and token stay in the main process
handleSync(ipcMain, { url: 'https://pdf.example.com/s/abc', token });
const id = await window.nexpdfSync.open({ name: 'Ana' });
window.nexpdfSync.on((id, event, payload) => { if (event === 'remote') redraw(); });
await window.nexpdfSync.call(id, 'addAnnotation', [0, 'Square', '#FF0000', 1, 'Olá', 50, 50, 150, 120]);
await window.nexpdfSync.flush(id);
const pdf = await window.nexpdfSync.bytes(id);
```

`window.nexpdfSync` also has `setPresence`, `peers`, `status`, `reload` (reopens the server's copy after a `reload` event) and `close`; sessions close with their window. Events: `remote`, `pushed`, `conflict`, `presence`, `status`, `reload`, `error`.

## Packaging the engine

Build it with `cargo build --release -p nexpdf-webviewer`. Ship the binary in one of these places, searched in this order:

1. `options.binary` or the `NEXPDF_BINARY` environment variable.
2. `process.resourcesPath/nexpdf/nexpdf-webviewer[.exe]`. With electron-builder, use `extraResources: [{ from: "bin/<platform>", to: "nexpdf" }]`.
3. `bin/<platform>-<arch>/` or `bin/` inside this package.

The license must be issued for platform `server` and app id `nexpdf-webviewer`, or set `NEXPDF_APP_ID`.

## Assistant

To get written answers with page citations, set `DEEPSEEK_API_KEY` (DeepSeek V4.1 Flash) or
`ANTHROPIC_API_KEY` (Claude) in the environment passed to the engine; `NEXPDF_AI_MODEL` picks
another model:

```js
startEngine({ env: { DEEPSEEK_API_KEY } })
```

Without a key, the assistant shows the most relevant passages.

## Try it

```bash
npx electron demo/main.js ../../target/shots/contrato.pdf
npm test   # engine and document API checks without Electron (build sdks/nodejs first: npm run build)
```
