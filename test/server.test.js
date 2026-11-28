// Checks the engine side without Electron: start on a random port, open, read back.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { startEngine, openDocument, documentBytes } = require('..');

const root = path.join(__dirname, '..', '..', '..');
const license = path.join(root, 'licensing', 'webviewer-trial.xml');
const fixture = (name) => path.join(__dirname, 'fixtures', name);
const info = async (engine) => (await fetch(`${engine.url}/api/info`)).json();

(async () => {
  const uiConfig = { theme: 'dark', language: 'pt' };
  const engine = await startEngine({ license, uiConfig });
  try {
    assert.match(engine.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    // Inline UI configuration reaches the viewer (the engine reads NEXPDF_UI_CONFIG as a file).
    assert.deepStrictEqual(await (await fetch(`${engine.url}/api/ui-config`)).json(), uiConfig);

    await openDocument(engine, fs.readFileSync(fixture('contrato.pdf')), 'contrato.pdf');
    let i = await info(engine);
    assert.strictEqual(i.page_count, 3);
    assert.strictEqual(i.filename, 'contrato.pdf');
    const out = await documentBytes(engine);
    assert.strictEqual(out.subarray(0, 5).toString(), '%PDF-');

    // Encrypted PDFs: missing / wrong password are reported, the right one opens.
    const locked = fs.readFileSync(fixture('locked.pdf'));
    await assert.rejects(openDocument(engine, locked, 'locked.pdf'), (e) => e.passwordRequired && !e.wrongPassword);
    await assert.rejects(openDocument(engine, locked, 'locked.pdf', { password: 'errada' }), (e) => e.passwordRequired && e.wrongPassword);
    await openDocument(engine, locked, 'locked.pdf', { password: 'segredo' });
    i = await info(engine);
    assert.strictEqual(i.filename, 'locked.pdf');
    assert.strictEqual(i.page_count, 3);
    console.log(`ok - engine at ${engine.url}, ${i.page_count} pages, saved ${out.length} bytes`);
  } finally {
    engine.close();
  }

  // A JSON string and a file path work too; an encrypted start file opens with `password`.
  const cfgFile = fixture('ui-config.test.json');
  fs.writeFileSync(cfgFile, '{"theme":"light"}');
  try {
    for (const cfg of ['{"theme":"light"}', cfgFile]) {
      const e = await startEngine({ license, uiConfig: cfg, file: fixture('locked.pdf'), password: 'segredo' });
      try {
        assert.deepStrictEqual(await (await fetch(`${e.url}/api/ui-config`)).json(), { theme: 'light' });
        assert.strictEqual((await info(e)).filename, 'locked.pdf');
      } finally {
        e.close();
      }
    }
  } finally {
    fs.rmSync(cfgFile, { force: true });
  }
  await assert.rejects(startEngine({ license, file: fixture('locked.pdf'), password: 'errada' }), (e) => e.wrongPassword);
  console.log('ok - ui config (object, JSON text, file) and encrypted start file');
})().catch((e) => { console.error(e); process.exit(1); });
