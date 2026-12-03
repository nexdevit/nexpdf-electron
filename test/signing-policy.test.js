// Who chooses the time-stamp authority, and who gets the host's headers (BIND-10). Needs no licence and no
// network: it checks the options a renderer call ends up with.
//   node --test test/signing-policy.test.js
const assert = require('node:assert/strict');
const { test } = require('node:test');

const { rendererOptions, handleSigning } = require('../signing');

const headers = { Authorization: 'Bearer secret' };
const asked = (url) => ({ level: 'B-T', tsaUrl: url, headers: { Authorization: 'stolen' }, fetch: 'x' });

test('a host-pinned tsaUrl wins and is the only place the headers go', () => {
  const o = rendererOptions({ tsaUrl: 'https://tsa.corp/ts', headers }, asked('http://127.0.0.1:8080/internal'));
  assert.equal(o.tsaUrl, 'https://tsa.corp/ts');
  assert.deepEqual(o.headers, headers);
  assert.equal(o.level, 'B-T');
});

test('without tsaUrl a renderer-chosen URL is refused unless the host opts in', () => {
  assert.throws(() => rendererOptions({ headers }, asked('http://169.254.169.254/latest')), /may not choose the time-stamp authority/);
  assert.throws(() => rendererOptions({ headers, allowRendererTsaUrl: false }, asked('http://tsa.example/ts')), /may not choose/);
});

test('allowRendererTsaUrl: true accepts http(s) only, never sends the host headers', () => {
  const o = rendererOptions({ headers, allowRendererTsaUrl: true }, asked('https://tsa.example/ts'));
  assert.equal(o.tsaUrl, 'https://tsa.example/ts');
  assert.equal(o.headers, undefined, 'the renderer cannot get the host credential sent to a URL of its choice');
  for (const bad of ['file:///etc/passwd', 'ftp://tsa.example/', 'javascript:alert(1)', 'not a url', 'https://user:pw@tsa.example/']) {
    assert.throws(() => rendererOptions({ allowRendererTsaUrl: true }, asked(bad)), /time-stamp URL/, bad);
  }
});

test('an allow-list takes origins and host names, and only those get the headers', () => {
  const opts = { headers, allowRendererTsaUrl: ['https://tsa.example', 'tsa2.example'] };
  assert.deepEqual(rendererOptions(opts, asked('https://tsa.example/path')).headers, headers);
  assert.deepEqual(rendererOptions(opts, asked('http://tsa2.example:8080/x')).headers, headers);
  assert.throws(() => rendererOptions(opts, asked('http://tsa.example/path')), /not allowed/, 'another scheme is another origin');
  assert.throws(() => rendererOptions(opts, asked('https://evil.example/')), /not allowed/);
});

test('no URL from anyone: the callback path, and the key tsa_url is treated like tsaUrl', () => {
  const cb = () => new Uint8Array([1]);
  assert.equal(rendererOptions({ tsa: cb }, { level: 'B-T' }).tsa, cb);
  assert.throws(() => rendererOptions({}, { tsa_url: 'http://x.example/' }), /may not choose/);
  assert.equal(rendererOptions({ tsaUrl: 'https://tsa.corp/', headers }, { tsa_url: 'http://x.example/' }).tsa_url, undefined);
});

test('handleSigning rejects a bad allowRendererTsaUrl', () => {
  assert.throws(() => handleSigning({ handle() {}, removeHandler() {} }, { allowRendererTsaUrl: 'https://x' }), TypeError);
});
