'use strict';
/**
 * NexPDF for Electron.
 *
 * The NexPDF engine runs as a native helper process (`nexpdf-webviewer`) bound to a random
 * loopback port; a BrowserWindow shows the complete NexPDF UI from it. Nothing leaves the
 * machine: the helper only accepts connections from 127.0.0.1.
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EXE = process.platform === 'win32' ? 'nexpdf-webviewer.exe' : 'nexpdf-webviewer';

/** Finds the engine binary: explicit option, NEXPDF_BINARY, bundled bin/, then the repo build. */
function findBinary(explicit) {
  const candidates = [
    explicit,
    process.env.NEXPDF_BINARY,
    process.resourcesPath && path.join(process.resourcesPath, 'nexpdf', EXE),
    path.join(__dirname, 'bin', `${process.platform}-${process.arch}`, EXE),
    path.join(__dirname, 'bin', EXE),
    path.join(__dirname, '..', '..', 'target', 'release', EXE),
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error(`NexPDF engine not found. Looked in:\n  ${candidates.join('\n  ')}`);
  return found;
}

/**
 * The engine reads NEXPDF_UI_CONFIG as a file path. An object, or a string holding JSON, is written
 * to a private temporary file; any other string is taken as the path of a JSON file.
 * @returns {{ file: string, cleanup: () => void }}
 */
function uiConfigFile(uiConfig) {
  if (typeof uiConfig === 'string' && !uiConfig.trimStart().startsWith('{')) {
    return { file: path.resolve(uiConfig), cleanup: () => {} };
  }
  const json = typeof uiConfig === 'string' ? uiConfig : JSON.stringify(uiConfig);
  JSON.parse(json); // fail here, not silently in the engine
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexpdf-'));
  const file = path.join(dir, 'ui-config.json');
  fs.writeFileSync(file, json, { mode: 0o600 });
  return { file, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/**
 * Starts the NexPDF engine.
 * @returns {Promise<{url: string, port: number, process: import('child_process').ChildProcess, close: () => void}>}
 */
async function startEngine({ binary, license, uiConfig, file, password, env } = {}) {
  const exe = findBinary(binary);
  const childEnv = { ...process.env, ...env, NEXPDF_ADDR: '127.0.0.1:0' };
  if (license) childEnv.NEXPDF_LICENSE = license;
  // The engine opens NEXPDF_FILE without a password; encrypted files are uploaded once it runs.
  if (file && password == null) childEnv.NEXPDF_FILE = path.resolve(file);
  const config = uiConfig ? uiConfigFile(uiConfig) : null;
  if (config) childEnv.NEXPDF_UI_CONFIG = config.file;
  const child = spawn(exe, [], { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const engine = await new Promise((resolve, reject) => {
    let out = '';
    // Only the SDK's own listeners are removed once the engine said where it runs (or failed): the
    // host's 'exit' / 'error' listeners on `process`, added after we return, are none of our business.
    const onError = (e) => fail(e);
    const onExit = (code) => fail(new Error(`NexPDF engine exited (${code}): ${out.trim()}`));
    const onStderr = (d) => { out += d; };
    const onStdout = (d) => {
      out += d;
      const m = /running at (http:\/\/[^\s]+)/.exec(out);
      if (!m) return;
      clearTimeout(timer);
      detach();
      child.once('exit', () => config && config.cleanup()); // the engine reads the file per request
      const url = m[1];
      resolve({ url, port: Number(new URL(url).port), process: child, close: () => { if (!child.killed) child.kill(); } });
    };
    const detach = () => {
      child.off('error', onError);
      child.off('exit', onExit);
      child.stdout.off('data', onStdout);
      child.stderr.off('data', onStderr);
      // Nobody reads the pipes any more: let them drain so a chatty engine never blocks on a full pipe.
      child.stdout.resume();
      child.stderr.resume();
      out = '';
    };
    const fail = (e) => { clearTimeout(timer); detach(); if (config) config.cleanup(); reject(e); };
    const timer = setTimeout(() => { child.kill(); fail(new Error('NexPDF engine did not start in time')); }, 15000);
    child.on('error', onError);
    child.on('exit', onExit);
    child.stderr.on('data', onStderr);
    child.stdout.on('data', onStdout);
  });
  if (file && password != null) {
    try {
      await openDocument(engine, fs.readFileSync(file), file, { password });
    } catch (e) {
      engine.close();
      throw e;
    }
  }
  return engine;
}

/**
 * Opens `bytes` (Buffer/Uint8Array) in a running engine. `options.password` opens an encrypted PDF.
 * A missing or wrong password rejects with an error whose `passwordRequired` is true.
 */
async function openDocument(engine, bytes, fileName = 'document.pdf', options = {}) {
  const headers = { 'X-Filename': encodeURIComponent(path.basename(fileName)) };
  if (options.password != null) headers['X-Password'] = encodeURIComponent(options.password);
  const res = await fetch(`${engine.url}/api/upload`, { method: 'POST', headers, body: bytes });
  if (!res.ok) {
    const reply = await res.json().catch(() => ({}));
    const err = new Error(`could not open ${fileName}: ${reply.error || `HTTP ${res.status}`}`);
    err.status = res.status;
    err.passwordRequired = res.status === 401 || reply.password_required === true;
    err.wrongPassword = reply.wrong_password === true;
    throw err;
  }
}

/** The current document (with all edits) as PDF bytes. */
async function documentBytes(engine) {
  const res = await fetch(`${engine.url}/api/download`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/**
 * Opens a window with the NexPDF reader.
 *
 * @param {object} [options]
 * @param {string} [options.file] PDF (or image / Office file) to open.
 * @param {string} [options.password] Password of `options.file`, when it is encrypted.
 * @param {object|string} [options.config] Shared UI configuration (see sdks/ui-config): an object,
 *   JSON text, or the path of a JSON file.
 * @param {string} [options.license] License key or path to the XML license file.
 * @param {string} [options.binary] Path to the nexpdf-webviewer engine.
 * @param {boolean} [options.menu=true] Install File menu items (Open, Save As).
 * @param {object} [options.window] Extra BrowserWindow options.
 */
async function openPdfWindow(options = {}) {
  const { BrowserWindow, Menu, dialog, shell, app } = require('electron');
  const engine = await startEngine({ binary: options.binary, license: options.license, uiConfig: options.config, file: options.file, password: options.password });
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    title: 'NexPDF',
    ...options.window,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, ...(options.window && options.window.webPreferences) },
  });
  const origin = new URL(engine.url).origin;
  // Keep the window on the engine; open other links in the user's browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url) && new URL(url).origin !== origin) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (new URL(url).origin !== origin) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); }
  });
  win.on('closed', () => engine.close());
  app.once('will-quit', () => engine.close());

  const api = {
    window: win,
    engine,
    async open(file, openOptions = {}) {
      await openDocument(engine, fs.readFileSync(file), file, openOptions);
      win.webContents.reload();
    },
    async save(file) {
      fs.writeFileSync(file, await documentBytes(engine));
    },
    bytes: () => documentBytes(engine),
  };

  if (options.menu !== false) {
    const fileMenu = {
      label: 'File',
      submenu: [
        {
          label: 'Open…', accelerator: 'CmdOrCtrl+O',
          click: async () => {
            const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Documents', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'tif', 'tiff', 'docx', 'xlsx', 'pptx'] }] });
            if (!r.canceled && r.filePaths[0]) await api.open(r.filePaths[0]).catch((e) => dialog.showErrorBox('NexPDF', e.message));
          },
        },
        {
          label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S',
          click: async () => {
            const r = await dialog.showSaveDialog(win, { defaultPath: 'document.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
            if (!r.canceled && r.filePath) await api.save(r.filePath).catch((e) => dialog.showErrorBox('NexPDF', e.message));
          },
        },
        { type: 'separator' },
        process.platform === 'darwin' ? { role: 'close' } : { role: 'quit' },
      ],
    };
    const template = [
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      fileMenu,
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  }

  // Downloads from the toolbar ask where to save, like a native app.
  win.webContents.session.on('will-download', (_e, item) => {
    item.setSaveDialogOptions({ defaultPath: item.getFilename() });
  });

  await win.loadURL(engine.url);
  return api;
}

const { documents, openDocumentFile } = require('./document');
const { handleSigning, setTsaCallback, getTsaCallback, withTsa } = require('./signing');
const { openSync, handleSync } = require('./sync');

module.exports = { openPdfWindow, startEngine, openDocument, documentBytes, findBinary, documents, openDocumentFile, handleSigning, setTsaCallback, getTsaCallback, withTsa, openSync, handleSync };
