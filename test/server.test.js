// Checks the engine side without Electron: start on a random port, open, read back.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { startEngine, openDocument, documentBytes } = require('..');

(async () => {
  const root = path.join(__dirname, '..', '..', '..');
  const engine = await startEngine({ license: path.join(root, 'licensing', 'webviewer-trial.xml') });
  try {
    assert.match(engine.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    const pdf = fs.readFileSync(path.join(root, 'target', 'shots', 'contrato.pdf'));
    await openDocument(engine, pdf, 'contrato.pdf');
    const info = await (await fetch(`${engine.url}/api/info`)).json();
    assert.strictEqual(info.page_count, 3);
    assert.strictEqual(info.filename, 'contrato.pdf');
    const out = await documentBytes(engine);
    assert.strictEqual(out.subarray(0, 5).toString(), '%PDF-');
    console.log(`ok - engine at ${engine.url}, ${info.page_count} pages, saved ${out.length} bytes`);
  } finally {
    engine.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
