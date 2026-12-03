// The in-process document API (WebAssembly engine of the Node.js SDK), without Electron or a helper.
// Build the engine first: `npm run build` in sdks/nodejs. Set NEXPDF_LICENSE (a key for platform
// `web`, app id NEXPDF_APP_ID or `nexpdf-electron-test`) to run the licensed part.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { documents, openDocumentFile } = require('..');

const fixture = (name) => path.join(__dirname, 'fixtures', name);

(async () => {
  const nex = documents();
  assert.strictEqual(documents(), nex, 'the engine loads once');
  console.log('NexPDF', nex.version(), nex.licenseStatus().state);

  // Viewing needs no license: open from a path, read, search, render, annotations, save.
  const doc = await openDocumentFile(fixture('contrato.pdf'));
  assert.strictEqual(doc.pageCount, 3);
  const text = doc.text(0);
  assert.ok(text.length > 0);
  const word = text.split(/\s+/).find((w) => /^\p{L}{4,}$/u.test(w));
  assert.ok(doc.search(word).length >= 1, `search finds "${word}"`);
  const png = doc.render(0, { dpi: 40 });
  assert.deepStrictEqual([...png.subarray(1, 4)], [0x50, 0x4e, 0x47]);
  assert.ok(Array.isArray(doc.annotations(0)));
  const { width, height } = doc.pageSize(0);
  assert.ok(width > 0 && height > 0);
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nexpdf-')), 'out.pdf');
  try {
    await doc.save(out);
    assert.strictEqual(fs.readFileSync(out).subarray(0, 5).toString(), '%PDF-');
    assert.strictEqual((await openDocumentFile(fs.readFileSync(out))).pageCount, 3, 'reopens from bytes');
  } finally {
    fs.rmSync(path.dirname(out), { recursive: true, force: true });
  }
  doc.close();

  // Encrypted PDFs: same password errors as openDocument / PdfWindow.open.
  const locked = fs.readFileSync(fixture('locked.pdf'));
  await assert.rejects(openDocumentFile(locked), (e) => e.passwordRequired && !e.wrongPassword);
  await assert.rejects(openDocumentFile(locked, { password: 'errada' }), (e) => e.passwordRequired && e.wrongPassword);
  assert.strictEqual((await openDocumentFile(locked, { password: 'segredo' })).pageCount, 3);
  console.log('ok - viewer paths (open, text, search, render, annotations, save, passwords)');

  const key = process.env.NEXPDF_LICENSE;
  if (key) nex.activateLicense(key.startsWith('NEX') || key.trim().startsWith('<') ? key : fs.readFileSync(key, 'utf8'), process.env.NEXPDF_APP_ID || 'nexpdf-electron-test');
  if (nex.licenseStatus().state === 'unlicensed') {
    console.log('ok (unlicensed: set NEXPDF_LICENSE to run the licensed part)');
    return;
  }
  const edit = await openDocumentFile(fixture('contrato.pdf'));
  assert.ok(edit.addAnnotation({ page: 0, kind: 'Highlight', rect: [72, 700, 300, 720], contents: 'Rever' }) >= 1);
  assert.strictEqual(edit.annotations(0).length, 1);
  const again = await openDocumentFile(edit.toBytes());
  assert.strictEqual(again.annotations(0)[0].contents, 'Rever');
  assert.ok(Array.isArray(edit.formFields()));
  const form = nex.PdfDocument.fromHtml('<p>Nome</p>');
  assert.ok(form.raw.addFormField(0, 'text', 'nome', 72, 700, 300, 720) >= 1);
  assert.ok(form.fillField('nome', 'Ana') >= 1);
  assert.strictEqual(form.exportForm().nome, 'Ana');
  const signed = edit.signTest({ signer: 'Teste' });
  assert.strictEqual(nex.verifySignatures(signed)[0].signature_ok, true);
  console.log('ok - licensed paths (annotations, forms, signature)');
})().catch((e) => { console.error(e); process.exit(1); });
