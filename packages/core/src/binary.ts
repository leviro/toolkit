/**
 * The web-standards binary contract.
 *
 * Every Toolkit API accepts `BinaryInput` and returns `Uint8Array`. Node
 * `Buffer` is a `Uint8Array` subclass so it flows through untouched; browser
 * `Blob`/`File` are normalized via `arrayBuffer()`. Nothing here touches
 * Node-only or Browser-only types in its signatures.
 */
import { ToolkitError } from './errors.js';

export type BinaryInput = Uint8Array | ArrayBuffer | ArrayBufferView | Blob;

/**
 * Cooperative cancellation check. Converts the DOMException into a Toolkit
 * error so consumers only ever catch one class.
 */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new ToolkitError('ABORTED', 'Operation aborted.', {
      details: { reason: signal.reason },
    });
  }
}

export interface ToUint8ArrayOptions {
  /** Reject inputs larger than this before copying. Checked against the declared size, not after allocation. */
  maxBytes?: number;
  signal?: AbortSignal;
}

function isBlob(value: unknown): value is Blob {
  return typeof Blob !== 'undefined' && value instanceof Blob;
}

/**
 * Normalize any binary input to a `Uint8Array`.
 *
 * - `Uint8Array` (incl. Node `Buffer`) is returned as-is: no copy, zero cost.
 * - `ArrayBuffer` gets a view, not a copy.
 * - Other `ArrayBufferView`s (DataView, typed arrays) get a byte view over the
 *   same buffer.
 * - `Blob` is the only input that allocates, and only after the byte-limit
 *   check passes.
 */
export async function toUint8Array(
  input: BinaryInput,
  options?: ToUint8ArrayOptions,
): Promise<Uint8Array> {
  throwIfAborted(options?.signal);

  if (input instanceof Uint8Array) {
    enforceMaxBytes(input.byteLength, options?.maxBytes);
    return input;
  }
  if (input instanceof ArrayBuffer) {
    enforceMaxBytes(input.byteLength, options?.maxBytes);
    return new Uint8Array(input);
  }
  if (ArrayBuffer.isView(input)) {
    enforceMaxBytes(input.byteLength, options?.maxBytes);
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (isBlob(input)) {
    enforceMaxBytes(input.size, options?.maxBytes);
    const buffer = await input.arrayBuffer();
    throwIfAborted(options?.signal);
    return new Uint8Array(buffer);
  }
  throw new ToolkitError(
    'INVALID_INPUT',
    'Unsupported binary input. Expected Uint8Array, ArrayBuffer, ArrayBufferView, or Blob.',
  );
}

function enforceMaxBytes(size: number, maxBytes?: number): void {
  if (maxBytes === undefined) return;
  // The old `size > maxBytes` comparison was false for NaN, silently
  // disabling the limit on a typo'd budget. Invalid is an error, not "off".
  if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `maxBytes must be a positive finite number, got ${String(maxBytes)}.`,
      { details: { maxBytes } },
    );
  }
  if (size > maxBytes) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Input of ${size} bytes exceeds the limit of ${maxBytes} bytes.`,
      {
        details: { size, maxBytes },
      },
    );
  }
}
