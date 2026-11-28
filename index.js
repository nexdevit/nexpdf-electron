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
 * Starts the NexPDF engine.
 * @returns {Promise<{url: string, port: number, process: import('child_process').ChildProcess, close: () => void}>}
 */
function startEngine({ binary, license, uiConfig, file, env } = {}) {
  const exe = findBinary(binary);
  const childEnv = { ...process.env, ...env, NEXPDF_ADDR: '127.0.0.1:0' };
  if (license) childEnv.NEXPDF_LICENSE = license;
  if (file) childEnv.NEXPDF_FILE = path.resolve(file);
  if (uiConfig) childEnv.NEXPDF_UI_CONFIG = typeof uiConfig === 'string' ? uiConfig : JSON.stringify(uiConfig);
  const child = spawn(exe, [], { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('NexPDF engine did not start in time')); }, 15000);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`NexPDF engine exited (${code}): ${out.trim()}`)); });
    child.stderr.on('data', (d) => { out += d; });
    child.stdout.on('data', (d) => {
      out += d;
      const m = /running at (http:\/\/[^\s]+)/.exec(out);
      if (!m) return;
      clearTimeout(timer);
      child.removeAllListeners('exit');
      const url = m[1];
      resolve({ url, port: Number(new URL(url).port), process: child, close: () => { if (!child.killed) child.kill(); } });
    });
  });
}

/** Opens `bytes` (Buffer/Uint8Array) in a running engine. */
async function openDocument(engine, bytes, fileName = 'document.pdf') {
  const res = await fetch(`${engine.url}/api/upload`, {
    method: 'POST',
    headers: { 'X-Filename': encodeURIComponent(path.basename(fileName)) },
    body: bytes,
  });
  if (!res.ok) throw new Error(`could not open ${fileName}: HTTP ${res.status}`);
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
 * @param {object|string} [options.config] Shared UI configuration (see sdks/ui-config).
 * @param {string} [options.license] License key or path to the XML license file.
 * @param {string} [options.binary] Path to the nexpdf-webviewer engine.
 * @param {boolean} [options.menu=true] Install File menu items (Open, Save As).
 * @param {object} [options.window] Extra BrowserWindow options.
 */
async function openPdfWindow(options = {}) {
  const { BrowserWindow, Menu, dialog, shell, app } = require('electron');
  const engine = await startEngine({ binary: options.binary, license: options.license, uiConfig: options.config, file: options.file });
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
    async open(file) {
      await openDocument(engine, fs.readFileSync(file), file);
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

module.exports = { openPdfWindow, startEngine, openDocument, documentBytes, findBinary };
