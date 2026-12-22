/**
 * Structured errors for every Toolkit package.
 *
 * One error class, one code union. Consumers map `code` to localized messages
 * at the UI edge; the codes themselves are stable across packages so a
 * `LIMIT_EXCEEDED` from `toolkit-pdf` means the same thing as one from
 * `toolkit-data`.
 */
export type ToolkitErrorCode =
  | 'INVALID_INPUT'
  | 'UNSUPPORTED_FORMAT'
  | 'ENCRYPTED_INPUT'
  | 'MALFORMED_INPUT'
  | 'LIMIT_EXCEEDED'
  | 'ARCHIVE_BOMB'
  | 'PIXEL_LIMIT_EXCEEDED'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'RUNTIME_UNSUPPORTED'
  | 'ENGINE_MISSING'
  | 'PROCESSING_FAILED';

export interface ToolkitErrorOptions {
  details?: Record<string, unknown>;
  cause?: unknown;
}

export class ToolkitError extends Error {
  readonly code: ToolkitErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: ToolkitErrorCode, message: string, options?: ToolkitErrorOptions) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ToolkitError';
    this.code = code;
    if (options?.details !== undefined) this.details = options.details;
  }
}

/** Narrow an unknown thrown value to a ToolkitError. */
export function isToolkitError(value: unknown): value is ToolkitError {
  return value instanceof ToolkitError;
}
