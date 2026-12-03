'use strict';
/**
 * In-process document API for the Electron main process (or any Node.js script): open, render,
 * read, search, annotate, fill forms, sign and save documents without a window or helper process.
 *
 * It is the Node.js SDK (`@nexdevit/nexpdf-node`): the NexPDF engine compiled to WebAssembly, so it
 * needs no native addon and runs on every platform Electron does. The wasm engine has its own
 * license check: activate a key issued for platform `web` with your app id as the host.
 *
 *   const { documents } = require('@nexdevit/nexpdf-electron');
 *   const { PdfDocument, activateLicense } = documents();
 *   activateLicense(fs.readFileSync('license.xml', 'utf8'), 'com.acme.reader');
 *   const doc = await PdfDocument.open('/path/to/in.pdf', { password });
 *   const png = doc.render(0, { dpi: 110 });
 *   await doc.save('/path/to/out.pdf');
 */
const path = require('node:path');

let api = null;

/**
 * Loads the engine once and returns the Node.js SDK's API: `PdfDocument`, `activateLicense`,
 * `licenseStatus`, `verifySignatures`, `externalSignatureData`, `completeExternalSignature`, …
 * Looks for the installed `@nexdevit/nexpdf-node` package, then for the copy in this repository.
 */
function documents() {
  if (api) return api;
  const candidates = ['@nexdevit/nexpdf-node', path.join(__dirname, '..', 'nodejs', 'document.cjs')];
  const errors = [];
  for (const id of candidates) {
    try {
      api = require(id);
      return api;
    } catch (e) {
      // Not installed, or an older release without the CommonJS entry.
      if (e.code !== 'MODULE_NOT_FOUND' && e.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw e;
      errors.push(`${id}: ${e.message.split('\n')[0]}`);
    }
  }
  throw new Error(`NexPDF document API not found: install @nexdevit/nexpdf-node (same version as this package).\n  ${errors.join('\n  ')}`);
}

/** Opens a document from a path or bytes (PDF, pictures, Office, EPUB / FictionBook / XPS, CBZ). */
function openDocumentFile(source, options) {
  return documents().PdfDocument.open(source, options);
}

module.exports = { documents, openDocumentFile };
