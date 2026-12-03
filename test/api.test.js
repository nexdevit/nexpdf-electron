// Every C function of nexpdf.h is reachable from documents() (the main-process API).
//   node --test test/api.test.js   (build the engine first: `npm run build` in sdks/nodejs)
const assert = require('node:assert/strict');
const { test } = require('node:test');

const { documents, handleSigning } = require('..');
const { apiProblems } = require('../../nodejs/test/helpers.cjs');

test('every header function is reachable from documents()', () => {
  const api = documents();
  assert.deepEqual(apiProblems(api, api.C_FUNCTIONS), []);
  for (const name of ['templateDocxFill', 'readBarcodesImageJson', 'ocrLoadModel', 'completeDocumentTimestamp', 'completeExternalSignatureOnline']) {
    assert.equal(typeof api[name], 'function', name);
  }
  assert.equal(typeof handleSigning, 'function');
});
