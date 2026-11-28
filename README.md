# NexPDF for Electron (`@nexdevit/nexpdf-electron`)

> This repository holds the open-source (MIT) bindings and viewer components of **NexPDF**, a commercial PDF SDK.
> The NexPDF engine it calls is proprietary and distributed separately as binaries; viewing works
> without a key, and every other feature needs a NexPDF license key. The engine for each release is
> attached to this repository's [Releases](../../releases). Synced from the NexPDF source tree at
> commit `1fafee2`.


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

## Packaging the engine

Build it with `cargo build --release -p nexpdf-webviewer`. Ship the binary in one of these places, searched in this order:

1. `options.binary` or the `NEXPDF_BINARY` environment variable.
2. `process.resourcesPath/nexpdf/nexpdf-webviewer[.exe]`. With electron-builder, use `extraResources: [{ from: "bin/<platform>", to: "nexpdf" }]`.
3. `bin/<platform>-<arch>/` or `bin/` inside this package.

The license must be issued for platform `server` and app id `nexpdf-webviewer`, or set `NEXPDF_APP_ID`.

## Assistant

To get written answers with page citations, set `ANTHROPIC_API_KEY` in the environment passed to the engine:

```js
startEngine({ env: { ANTHROPIC_API_KEY } })
```

Without a key, the assistant shows the most relevant passages.

## Try it

```bash
npx electron demo/main.js ../../target/shots/contrato.pdf
npm test   # engine checks without Electron
```
