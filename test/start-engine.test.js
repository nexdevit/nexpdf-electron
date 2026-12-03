// startEngine's stdout handling (BIND-12), with a stand-in engine script: no native engine needed.
//   node --test test/start-engine.test.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const { startEngine } = require('..');

function fakeEngine(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexpdf-fake-'));
  const file = path.join(dir, 'engine.sh');
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return { file, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('after "running at" the SDK lets go of the pipes and only its own listeners', { skip: process.platform === 'win32' }, async () => {
  const fake = fakeEngine('echo "NexPDF running at http://127.0.0.1:4321"; sleep 0.2; echo "running at http://127.0.0.1:9999"; sleep 5');
  try {
    const hostExit = [];
    const engine = await startEngine({ binary: fake.file });
    engine.process.on('exit', (code, sig) => hostExit.push(sig ?? code));
    assert.equal(engine.port, 4321);
    assert.equal(engine.process.stdout.listenerCount('data'), 0, 'the stdout reader is gone');
    assert.equal(engine.process.stderr.listenerCount('data'), 0, 'the stderr reader is gone');
    await new Promise((r) => setTimeout(r, 400)); // a later line must not matter
    assert.equal(engine.port, 4321);
    // The host's own exit listener survives the SDK's clean-up.
    engine.close();
    await new Promise((r) => engine.process.once('exit', r));
    assert.equal(hostExit.length, 1);
  } finally {
    fake.cleanup();
  }
});

test('an engine that exits before it says where it runs rejects with its output', { skip: process.platform === 'win32' }, async () => {
  const fake = fakeEngine('echo "licence missing" >&2; exit 3');
  try {
    await assert.rejects(startEngine({ binary: fake.file }), /exited \(3\): licence missing/);
  } finally {
    fake.cleanup();
  }
});
