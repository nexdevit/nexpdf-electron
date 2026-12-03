import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron';
import type { ChildProcess } from 'child_process';
import type * as NexPdfNode from '@nexdevit/nexpdf-node';
import type { NexPdfSync, SyncOptions, SyncPeer, SyncPushResult, SyncStatus } from '@nexdevit/nexpdf-node/sync';

export interface NexPdfEngine {
  /** Loopback URL of the engine, e.g. http://127.0.0.1:53122 */
  url: string;
  port: number;
  process: ChildProcess;
  close(): void;
}

export interface EngineOptions {
  /** Path to the nexpdf-webviewer engine. Default: NEXPDF_BINARY, bundled bin/, then the repo build. */
  binary?: string;
  /** License key or path to the XML license file. */
  license?: string;
  /** Shared UI configuration (see sdks/ui-config): an object, JSON text, or the path of a JSON file. */
  uiConfig?: object | string;
  /** Document to open at start. */
  file?: string;
  /** Password of `file`, when it is an encrypted PDF. */
  password?: string;
  env?: Record<string, string>;
}

export interface OpenOptions {
  /** Password of an encrypted PDF. */
  password?: string;
}

/** Rejection of openDocument / PdfWindow.open. */
export interface OpenError extends Error {
  status: number;
  /** The file is encrypted and the password was missing or wrong. */
  passwordRequired: boolean;
  wrongPassword: boolean;
}

export interface PdfWindowOptions {
  file?: string;
  /** Password of `file`, when it is an encrypted PDF. */
  password?: string;
  /** Shared UI configuration (see sdks/ui-config): an object, JSON text, or the path of a JSON file. */
  config?: object | string;
  license?: string;
  binary?: string;
  /** Install File menu items (Open, Save As). Default true. */
  menu?: boolean;
  window?: BrowserWindowConstructorOptions;
}

export interface PdfWindow {
  window: BrowserWindow;
  engine: NexPdfEngine;
  /** Opens another file in the window; pass `{ password }` for an encrypted PDF. */
  open(file: string, options?: OpenOptions): Promise<void>;
  /** Writes the current document, with all edits, to `file`. */
  save(file: string): Promise<void>;
  /** The current document as PDF bytes. */
  bytes(): Promise<Buffer>;
}

export function openPdfWindow(options?: PdfWindowOptions): Promise<PdfWindow>;
export function startEngine(options?: EngineOptions): Promise<NexPdfEngine>;
export function openDocument(engine: NexPdfEngine, bytes: Uint8Array, fileName?: string, options?: OpenOptions): Promise<void>;
export function documentBytes(engine: NexPdfEngine): Promise<Buffer>;
export function findBinary(explicit?: string): string;

/**
 * The in-process document API (the Node.js SDK's WebAssembly engine) for the main process: open from
 * a path or bytes, render, text, search, annotations, forms, signatures, save. No window or helper
 * process. Its license is checked by the wasm engine: a key for platform `web`, your app id as host.
 */
export type DocumentApi = Omit<typeof NexPdfNode, 'NexPdfClient'>;
export type PdfDocument = NexPdfNode.PdfDocument;
/** Loads the engine once and returns the document API. */
export function documents(): DocumentApi;
/** Opens a PDF, picture, Office file, EPUB / FictionBook / XPS book or CBZ comic from a path or bytes. */
export function openDocumentFile(source: NexPdfNode.Source, options?: { password?: string }): Promise<NexPdfNode.PdfDocument>;

/** Options of `handleSigning`. */
export interface SigningHandlerOptions {
  /** Time-stamp authority for every renderer call (the renderer's `tsaUrl` is then ignored). `headers` go only to it. */
  tsaUrl?: string;
  /**
   * Without `tsaUrl`, a renderer-supplied `tsaUrl` is refused unless this opts in: an array of allowed origins /
   * host names (`headers` are sent to these), or `true` for any http(s) URL (no `headers`; a renderer can then
   * make the main process POST to any address). Default: false.
   */
  allowRendererTsaUrl?: boolean | string[];
  /** Used for every time-stamp, OCSP and CRL request (proxy, authentication). */
  fetch?: NexPdfNode.NetworkOptions['fetch'];
  /** Extra headers for the time-stamp authority: sent to `tsaUrl`, or to renderer URLs in the `allowRendererTsaUrl` list, never to other URLs. */
  headers?: Record<string, string>;
  /** Answers time-stamp requests when no `tsaUrl` is set here or by the renderer (default: the setTsaCallback one). */
  tsa?: TsaCallback;
}

/** DER RFC 3161 TimeStampReq in, DER TimeStampResp (or TimeStampToken) out. */
export type TsaCallback = (request: Uint8Array) => Uint8Array | ArrayBuffer | Promise<Uint8Array | ArrayBuffer>;

/**
 * Registers a time-stamp authority for the main process (null unregisters), like
 * nexpdf_set_tsa_callback in the native SDKs: used by handleSigning calls and withTsa() options
 * that need a time-stamp and name no TSA URL. A throw or an empty answer fails the call.
 */
export function setTsaCallback(callback: TsaCallback | null): void;
/** The registered TSA callback, or null. */
export function getTsaCallback(): TsaCallback | null;
/** `options` with the registered TSA callback as `tsa` when they name no TSA (for the Node.js SDK's online signing calls). */
export function withTsa<T extends object>(options?: T): T & { tsa?: TsaCallback };

/**
 * Answers `window.nexpdfSigning` calls (from the `@nexdevit/nexpdf-electron/preload` script) in the
 * main process: signing at B-B, B-T, B-LT and B-LTA with the main process's network access.
 * Returns a function that removes the handler.
 */
export function handleSigning(
  ipcMain: { handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void; removeHandler(channel: string): void },
  options?: SigningHandlerOptions,
): () => void;

/** What the preload script exposes as `window.nexpdfSigning` in the renderer. Documents travel as bytes. */
export interface RendererSigning {
  signOnline(pdf: Uint8Array, p12: Uint8Array, password: string, options?: NexPdfNode.SignOnlineOptions): Promise<Uint8Array>;
  prepareExternalSignature(pdf: Uint8Array, cert: Uint8Array, options?: NexPdfNode.SignOptions): Promise<Uint8Array>;
  externalSignatureData(prepared: Uint8Array, cert: Uint8Array): Promise<Uint8Array>;
  completeExternalSignatureOnline(prepared: Uint8Array, cert: Uint8Array, signature: Uint8Array, options?: NexPdfNode.CompleteOnlineOptions): Promise<Uint8Array>;
  upgradeSignature(pdf: Uint8Array, level: NexPdfNode.PadesLevel, options?: NexPdfNode.LevelOptions): Promise<Uint8Array>;
  timestampSignature(pdf: Uint8Array, options?: NexPdfNode.TimestampOptions): Promise<Uint8Array>;
  addLtvOnline(pdf: Uint8Array, options?: NexPdfNode.NetworkOptions): Promise<Uint8Array>;
  timestampDocument(pdf: Uint8Array, options?: NexPdfNode.DocumentTimestampOptions): Promise<Uint8Array>;
  verifySignatures(pdf: Uint8Array): Promise<Array<Record<string, unknown>>>;
}

/** A synchronised document in the main process (see `openSync`). */
export interface SyncSession {
  doc: NexPdfNode.PdfDocument;
  sync: NexPdfSync;
  /** Stops syncing and frees the document openSync opened. */
  close(): void;
}

/** Options of `openSync`: the sync client's, plus the starting document. */
export interface OpenSyncOptions extends SyncOptions {
  /** The starting PDF (bytes or an open document); default: the server's current copy. */
  document?: Uint8Array | NexPdfNode.PdfDocument;
}

/**
 * Opens a document kept in sync with a NexPDF WebViewer server, in the main process: the
 * Node.js SDK's sync client over the in-process engine. Resolves once connected.
 */
export function openSync(options: OpenSyncOptions): Promise<SyncSession>;

/**
 * Answers `window.nexpdfSync` calls (from the preload script) in the main process. `options.url`
 * (and `token`, `fetch`, …) are fixed here; a renderer may set only name, color, clientId,
 * transport and flushInterval. Returns a function that removes the handler and closes every session.
 */
export function handleSync(
  ipcMain: { handle(channel: string, listener: (event: any, ...args: any[]) => unknown): void; removeHandler(channel: string): void },
  options: SyncOptions,
): () => void;

/** What the preload script exposes as `window.nexpdfSync` in the renderer. */
export interface RendererSync {
  /** Opens a session on the server's document (or `document`); resolves to its id. */
  open(options?: Pick<SyncOptions, 'name' | 'color' | 'clientId' | 'transport' | 'flushInterval'>, document?: Uint8Array): Promise<number>;
  /** Calls a method of the session's engine document (a `WasmDocument` method, e.g. `addAnnotation`). */
  call(id: number, method: string, args?: unknown[]): Promise<unknown>;
  flush(id: number): Promise<SyncPushResult | null>;
  setPresence(id: number, presence: { page?: number; cursor?: { x: number; y: number } | null }): Promise<void>;
  /** The session's document as PDF bytes. */
  bytes(id: number): Promise<Uint8Array>;
  peers(id: number): Promise<SyncPeer[]>;
  status(id: number): Promise<SyncStatus>;
  /** Reopens the server's copy (after a `reload` event); resolves to the new sequence number. */
  reload(id: number): Promise<number>;
  close(id: number): Promise<boolean>;
  /** Events of every session: remote, pushed, conflict, presence, status, reload, error. Returns an unsubscribe function. */
  on(handler: (id: number, event: 'remote' | 'pushed' | 'conflict' | 'presence' | 'status' | 'reload' | 'error', payload: unknown) => void): () => void;
}
