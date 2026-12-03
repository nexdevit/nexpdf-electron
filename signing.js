'use strict';
/**
 * Online signing (PAdES B-T, B-LT, B-LTA) for Electron windows.
 *
 * The main process has the document API (`documents()`) with network access, so it signs at any
 * level itself. A renderer (sandboxed, context-isolated) asks the main process through IPC:
 *
 *   // main.js
 *   const { handleSigning } = require('@nexdevit/nexpdf-electron');
 *   handleSigning(ipcMain, { tsaUrl: 'http://timestamp.digicert.com' });
 *   new BrowserWindow({ webPreferences: { preload: require.resolve('@nexdevit/nexpdf-electron/preload') } });
 *
 *   // renderer
 *   const signed = await window.nexpdfSigning.signOnline(pdfBytes, p12Bytes, password, { level: 'B-LTA' });
 *
 * A time-stamp authority given by the application (the Electron form of the native SDKs'
 * nexpdf_set_tsa_callback) is registered once in the main process and used by every signing call
 * that needs a time-stamp and has no TSA URL, the renderer's calls included:
 *
 *   setTsaCallback(async (request) => myTsa.stamp(request)); // DER TimeStampReq in, DER response out
 *
 * A renderer can also run the web SDK's engine itself (`@nexdevit/nexpdf-web/engine`): its
 * `signOnline` works the same with the renderer's `fetch`, when the authorities allow CORS.
 */
const { documents } = require('./document');

const CHANNEL = 'nexpdf:signing';

let tsaCallback = null;

/**
 * Registers `callback` (null unregisters) process-wide in the main process: `(request: Uint8Array)
 * => Uint8Array | Promise<Uint8Array>` turns a DER RFC 3161 TimeStampReq into the DER
 * TimeStampResp (or TimeStampToken), for example by POSTing it to the company TSA. It is used,
 * like nexpdf_set_tsa_callback in the native SDKs, by every call through handleSigning and
 * withTsa() that needs a time-stamp (B-T, B-LTA, timestampSignature, timestampDocument) and has
 * no TSA URL: a `tsaUrl` (handleSigning's, else the caller's) always wins. A throw or an empty
 * answer fails the call with "TSA callback failed".
 */
function setTsaCallback(callback) {
  if (callback != null && typeof callback !== 'function') throw new TypeError('NexPDF: setTsaCallback takes a function (request bytes) => response bytes, or null');
  tsaCallback = callback ?? null;
}

/** The registered TSA callback, or null. */
function getTsaCallback() {
  return tsaCallback;
}

/**
 * `options` for the Node.js SDK's online signing calls (`doc.signOnline`, `timestampSignature`,
 * `timestampDocument`, `upgradeSignature`, `completeExternalSignatureOnline`) in the main process,
 * with the registered TSA callback as `tsa` when they name no TSA themselves.
 */
function withTsa(options = {}) {
  const o = { ...options };
  if (tsaCallback && o.tsa == null && !o.tsaUrl && !o.tsa_url) o.tsa = tsaCallback;
  return o;
}

/**
 * The calls a renderer may make (documents travel as bytes), and the position of their options
 * argument (null: none).
 */
const CALLS = {
  signOnline: [3, async (api, pdf, p12, password, options) => {
    const doc = api.PdfDocument.fromBytes(pdf);
    try {
      return await doc.signOnline(p12, password, options);
    } finally {
      doc.close();
    }
  }],
  prepareExternalSignature: [2, (api, pdf, cert, options) => {
    const doc = api.PdfDocument.fromBytes(pdf);
    try {
      return doc.prepareExternalSignature(cert, options);
    } finally {
      doc.close();
    }
  }],
  externalSignatureData: [null, (api, prepared, cert) => api.externalSignatureData(prepared, cert)],
  completeExternalSignatureOnline: [3, (api, prepared, cert, signature, options) => api.completeExternalSignatureOnline(prepared, cert, signature, options)],
  upgradeSignature: [2, (api, pdf, level, options) => api.upgradeSignature(pdf, level, options)],
  timestampSignature: [1, (api, pdf, options) => api.timestampSignature(pdf, options)],
  addLtvOnline: [1, (api, pdf, options) => api.addLtvOnline(pdf, options)],
  timestampDocument: [1, (api, pdf, options) => api.timestampDocument(pdf, options)],
  verifySignatures: [null, (api, pdf) => api.verifySignatures(pdf)],
};

/** Option keys a renderer may set (no `fetch` / `headers`: the main process owns the network). */
const RENDERER_OPTIONS = new Set(['level', 'tsaUrl', 'tsa_url', 'ltv', 'timestamp', 'hash', 'field', 'reserved', 'algorithm', 'name', 'reason', 'location', 'contact', 'appearance', 'maxRounds']);

/** A renderer-supplied time-stamp URL, checked: http(s) only, no embedded credentials. */
function checkedTsaUrl(value) {
  let u;
  try {
    u = new URL(String(value));
  } catch {
    throw new Error('NexPDF: the time-stamp URL given by the renderer is not a valid URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`NexPDF: the time-stamp URL must be http or https, not ${u.protocol}`);
  if (u.username || u.password) throw new Error('NexPDF: the time-stamp URL must not carry credentials');
  return u;
}

/** Whether `u` is in the host's allow-list (entries: an origin such as `https://tsa.example.com`, or a bare host name). */
function inAllowList(u, list) {
  return list.some((entry) => {
    const e = String(entry);
    if (/^https?:\/\//i.test(e)) {
      try {
        return new URL(e).origin === u.origin;
      } catch {
        return false;
      }
    }
    return e.toLowerCase() === u.hostname.toLowerCase();
  });
}

/** The options a renderer call runs with: what the renderer may set, plus what the main process decides. */
function rendererOptions(options, given) {
  const allow = options.allowRendererTsaUrl;
  const clean = Object.fromEntries(Object.entries(given).filter(([k]) => RENDERER_OPTIONS.has(k)));
  const asked = clean.tsaUrl ?? clean.tsa_url;
  delete clean.tsa_url;
  delete clean.tsaUrl;
  let sendHeaders = false;
  if (options.tsaUrl) {
    clean.tsaUrl = options.tsaUrl;
    sendHeaders = true;
  } else if (asked) {
    if (!allow) throw new Error('NexPDF: the renderer may not choose the time-stamp authority: set tsaUrl in handleSigning, or allowRendererTsaUrl');
    const u = checkedTsaUrl(asked);
    if (Array.isArray(allow)) {
      if (!inAllowList(u, allow)) throw new Error(`NexPDF: time-stamp authority ${u.origin} is not allowed`);
      sendHeaders = true;
    }
    clean.tsaUrl = u.href;
  } else {
    const tsa = options.tsa ?? tsaCallback;
    if (tsa) clean.tsa = tsa;
  }
  if (options.fetch) clean.fetch = options.fetch;
  if (options.headers && sendHeaders) clean.headers = options.headers;
  return clean;
}

/**
 * Answers the renderer's signing calls in the main process.
 *
 * Which time-stamp authority a renderer call uses is the main process's decision, because the renderer
 * may be compromised (a page with injected script) and the main process POSTs to the URL with its own
 * network and credentials:
 *  - `options.tsaUrl` pins the authority; the renderer's choice is ignored. `options.headers`
 *    (proxy / authentication) go only to this URL.
 *  - Without `tsaUrl`, a renderer-supplied `tsaUrl` is refused, unless the host opts in with
 *    `options.allowRendererTsaUrl`: an array of allowed origins / host names (`['https://tsa.example.com']`;
 *    `options.headers` are sent to these, the host having named them), or `true` for any http(s) URL
 *    (without `options.headers`: this lets a renderer make the main process POST to any address, so prefer
 *    the list).
 *  - Otherwise `options.tsa` (a function as for setTsaCallback), else the callback registered with
 *    setTsaCallback, answers the time-stamp requests of calls whose renderer gave no TSA URL.
 * `options.fetch` is used for every request.
 * @returns {() => void} removes the handler
 */
function handleSigning(ipcMain, options = {}) {
  const allow = options.allowRendererTsaUrl;
  if (allow != null && allow !== true && allow !== false && !Array.isArray(allow)) {
    throw new TypeError('NexPDF: allowRendererTsaUrl is true, false or an array of origins / host names');
  }
  ipcMain.handle(CHANNEL, (_event, call, args) => {
    const entry = Object.prototype.hasOwnProperty.call(CALLS, call) ? CALLS[call] : null;
    if (!entry) throw new Error(`NexPDF: unknown signing call ${JSON.stringify(call)}`);
    const [at, fn] = entry;
    const list = Array.isArray(args) ? args.slice() : [];
    if (at !== null) {
      const given = list[at] && typeof list[at] === 'object' ? list[at] : {};
      const clean = rendererOptions(options, given);
      list.length = Math.max(list.length, at + 1);
      list[at] = clean;
    }
    return fn(documents(), ...list);
  });
  return () => ipcMain.removeHandler(CHANNEL);
}

module.exports = { handleSigning, rendererOptions, setTsaCallback, getTsaCallback, withTsa, SIGNING_CHANNEL: CHANNEL, SIGNING_CALLS: Object.keys(CALLS) };
