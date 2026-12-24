/**
 * QR generation — the engine is the OPTIONAL peer `qrcode@^1.5.4` (MIT),
 * loaded through a guarded dynamic import so this module — and the root
 * entry that re-exports it — never pulls `qrcode` into a bundle statically.
 * Absent peer → typed `ENGINE_MISSING`.
 *
 * ECC honesty ("weakerEcc step-down reporting"): when a payload
 * cannot fit at the requested error-correction level, the level steps down
 * (H→Q→M→L) and the result says exactly what was drawn (`ecc`) versus what
 * was asked for (`requestedEcc`, with `droppedTo` naming the level actually
 * used). A silently weaker QR is how codes get printed that scanners read as
 * the wrong thing.
 *
 * PNG rasterization stays out (adapter territory). `qrDataUrl` returns an
 * SVG data URL — deterministic and dependency-free on both runtimes.
 */

import { ToolkitError } from '@leviro/toolkit-core';
import { base64Encode } from '../encoding/base64.js';
import { assertOptionsObject } from '../options.js';

export type QrEcc = 'L' | 'M' | 'Q' | 'H';

/** Ordered strongest-capacity-first, matching the `qrcode` package. */
export const QR_ECC_LEVELS: readonly QrEcc[] = ['L', 'M', 'Q', 'H'];

/**
 * The next weaker correction level, or null at 'L'.
 */
export function weakerEcc(ecc: QrEcc): QrEcc | null {
  const index = QR_ECC_LEVELS.indexOf(ecc);
  return index > 0 ? (QR_ECC_LEVELS[index - 1] as QrEcc) : null;
}

/**
 * Maximum payload: version-40 QR at ECC L holds 2953 bytes in binary mode.
 * Beyond that no engine can encode it and the failure is the caller's bug.
 */
export const MAX_QR_PAYLOAD_BYTES = 2953;

/** The slice of the `qrcode` package this module uses — structurally typed
 * so the public `.d.ts` never references the optional peer's types. */
interface QrcodeModule {
  create(
    text: string,
    options: { errorCorrectionLevel: QrEcc; version?: number },
  ): { modules: { size: number; data: Uint8Array } };
  toString(
    text: string,
    options: {
      type: 'svg';
      errorCorrectionLevel: QrEcc;
      margin?: number;
      width?: number;
      version?: number;
      color?: { dark: string; light: string };
    },
  ): Promise<string>;
}

const HEX = /^#(?:[0-9a-fA-F]{6})$/;

async function loadQrcode(): Promise<QrcodeModule> {
  try {
    const mod = (await import('qrcode')) as unknown as QrcodeModule | { default: QrcodeModule };
    // Node CJS interop: the package's exports may arrive under `default`.
    const qr =
      typeof (mod as QrcodeModule).create === 'function'
        ? (mod as QrcodeModule)
        : (mod as { default: QrcodeModule }).default;
    if (!qr || typeof qr.create !== 'function') throw new Error('shape');
    return qr;
  } catch {
    throw new ToolkitError(
      'ENGINE_MISSING',
      'QR generation requires the optional peer dependency "qrcode" (^1.5.4). Install it to use @leviro/toolkit-utils/qr.',
    );
  }
}

function assertPayload(text: string): Uint8Array {
  if (typeof text !== 'string') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `qr: payload must be a non-empty string, got ${text === null ? 'null' : typeof text}.`,
    );
  }
  if (text.length === 0) {
    throw new ToolkitError('INVALID_INPUT', 'qr: payload must be a non-empty string.');
  }
  if (text.length > MAX_QR_PAYLOAD_BYTES) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `qr: payload of at least ${String(text.length)} bytes exceeds the ${String(MAX_QR_PAYLOAD_BYTES)}-byte QR capacity.`,
      { details: { bytes: text.length, max: MAX_QR_PAYLOAD_BYTES } },
    );
  }
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength > MAX_QR_PAYLOAD_BYTES) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `qr: payload of ${String(bytes.byteLength)} bytes exceeds the ${String(MAX_QR_PAYLOAD_BYTES)}-byte QR capacity.`,
      { details: { bytes: bytes.byteLength, max: MAX_QR_PAYLOAD_BYTES } },
    );
  }
  return bytes;
}

function assertVersion(version: number | undefined, fnName: string): void {
  if (version !== undefined && (!Number.isInteger(version) || version < 1 || version > 40)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `${fnName}: version must be an integer in [1, 40], got ${String(version)}.`,
    );
  }
}

function assertEcc(ecc: QrEcc | undefined): QrEcc {
  if (ecc !== undefined && !QR_ECC_LEVELS.includes(ecc)) {
    throw new ToolkitError('INVALID_INPUT', `qr: unknown ECC level ${String(ecc)}.`);
  }
  return ecc ?? 'M';
}

export interface QrOutcome<T> {
  result: T;
  /** The ECC level actually used. */
  ecc: QrEcc;
  /** The ECC level the caller asked for. */
  requestedEcc: QrEcc;
  /** Set when the payload forced a step-down: the level that was drawn. */
  droppedTo: QrEcc | null;
}

/**
 * Run an engine call with honest ECC step-down: on a capacity failure, try
 * progressively weaker levels and report what happened. Only engine-thrown
 * errors step down — everything this module validates itself throws first.
 */
async function withEccFallback<T>(
  requestedEcc: QrEcc,
  call: (level: QrEcc) => Promise<T>,
): Promise<QrOutcome<T>> {
  let level: QrEcc | null = requestedEcc;
  let lastError: unknown;
  while (level !== null) {
    try {
      const result = await call(level);
      return { result, ecc: level, requestedEcc, droppedTo: level === requestedEcc ? null : level };
    } catch (error) {
      lastError = error;
      level = weakerEcc(level);
    }
  }
  if (lastError instanceof ToolkitError) throw lastError;
  throw new ToolkitError(
    'PROCESSING_FAILED',
    `qr: payload cannot be encoded at any ECC level (requested ${requestedEcc}).`,
    { cause: lastError },
  );
}

/**
 * QR symbol as a boolean matrix (`true` = dark module), row-major,
 * `matrix.length === matrix[0].length === symbol size`.
 */
export async function qrMatrix(
  text: string,
  options: { ecc?: QrEcc; version?: number } = {},
): Promise<QrOutcome<boolean[][]>> {
  assertOptionsObject(options, 'qrMatrix');
  assertPayload(text);
  const ecc = assertEcc(options.ecc);
  assertVersion(options.version, 'qrMatrix');
  const qr = await loadQrcode();
  return withEccFallback(ecc, async (level) => {
    const symbol = qr.create(text, {
      errorCorrectionLevel: level,
      ...(options.version !== undefined ? { version: options.version } : {}),
    });
    const size = symbol.modules.size;
    const data = symbol.modules.data;
    const matrix: boolean[][] = [];
    for (let y = 0; y < size; y++) {
      const row: boolean[] = [];
      for (let x = 0; x < size; x++) row.push(data[y * size + x] === 1);
      matrix.push(row);
    }
    return matrix;
  });
}

export interface QrSvgOptions {
  ecc?: QrEcc;
  /** Dark module color, `#rrggbb`. Default '#000000'. */
  dark?: string;
  /** Light module color, `#rrggbb`. Default '#ffffff'. */
  light?: string;
  /** Quiet zone in modules. Default 4. */
  margin?: number;
  /** Output width in pixels (scales modules). */
  width?: number;
  version?: number;
}

/**
 * QR as a standalone SVG string. Colors are hex-validated before they reach
 * any attribute; qrcode's SVG output embeds only its own markup plus those
 * two validated values, so nothing user-controlled is interpolated raw.
 */
export async function qrSvg(text: string, options: QrSvgOptions = {}): Promise<QrOutcome<string>> {
  assertOptionsObject(options, 'qrSvg');
  assertPayload(text);
  const ecc = assertEcc(options.ecc);
  assertVersion(options.version, 'qrSvg');
  const dark = options.dark ?? '#000000';
  const light = options.light ?? '#ffffff';
  if (
    typeof dark !== 'string' ||
    typeof light !== 'string' ||
    !HEX.test(dark) ||
    !HEX.test(light)
  ) {
    throw new ToolkitError('INVALID_INPUT', 'qrSvg: dark and light must be #rrggbb hex colors.');
  }
  if (
    options.margin !== undefined &&
    (!Number.isInteger(options.margin) || options.margin < 0 || options.margin > 16)
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `qrSvg: margin must be an integer in [0, 16], got ${String(options.margin)}.`,
    );
  }
  if (
    options.width !== undefined &&
    (!Number.isInteger(options.width) || options.width < 21 || options.width > 4096)
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `qrSvg: width must be an integer in [21, 4096], got ${String(options.width)}.`,
    );
  }
  const qr = await loadQrcode();
  return withEccFallback(ecc, (level) =>
    qr.toString(text, {
      type: 'svg',
      errorCorrectionLevel: level,
      color: { dark, light },
      ...(options.margin !== undefined ? { margin: options.margin } : {}),
      ...(options.width !== undefined ? { width: options.width } : {}),
      ...(options.version !== undefined ? { version: options.version } : {}),
    }),
  );
}

export interface QrDataUrlOptions {
  ecc?: QrEcc;
  dark?: string;
  light?: string;
  margin?: number;
}

/**
 * QR as an `data:image/svg+xml;base64,…` URL. PNG data URLs would drag a
 * rasterizer into every runtime; SVG renders everywhere a browser does and
 * costs no dependencies.
 */
export async function qrDataUrl(
  text: string,
  options: QrDataUrlOptions = {},
): Promise<QrOutcome<string>> {
  assertOptionsObject(options, 'qrDataUrl');
  const svgOutcome = await qrSvg(text, options);
  const dataUrl = `data:image/svg+xml;base64,${base64Encode(svgOutcome.result)}`;
  return { ...svgOutcome, result: dataUrl };
}
