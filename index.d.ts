import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron';
import type { ChildProcess } from 'child_process';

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
