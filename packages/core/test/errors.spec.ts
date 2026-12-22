import { describe, expect, it } from 'vitest';
import { isToolkitError, ToolkitError } from '../src/errors.js';

describe('ToolkitError', () => {
  it('carries code, name, and message', () => {
    const err = new ToolkitError('MALFORMED_INPUT', 'bad bytes');
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(ToolkitError);
    expect(err.name).toBe('ToolkitError');
    expect(err.code).toBe('MALFORMED_INPUT');
    expect(err.message).toBe('bad bytes');
    expect(err.details).toBeUndefined();
  });

  it('carries details and cause', () => {
    const cause = new Error('inner');
    const err = new ToolkitError('LIMIT_EXCEEDED', 'too big', {
      details: { size: 10, maxBytes: 5 },
      cause,
    });
    expect(err.details).toEqual({ size: 10, maxBytes: 5 });
    expect(err.cause).toBe(cause);
  });

  it('isToolkitError narrows without matching lookalikes', () => {
    expect(isToolkitError(new ToolkitError('ABORTED', 'x'))).toBe(true);
    expect(isToolkitError(new Error('x'))).toBe(false);
    expect(isToolkitError(null)).toBe(false);
    expect(isToolkitError({ code: 'ABORTED' })).toBe(false);
  });

  it('survives cross-realm instanceof checks via name+code duck typing at the edges', () => {
    // instanceof fails across VM contexts; consumers get isToolkitError plus
    // a structural fallback. Pin the structural shape.
    const err = new ToolkitError('PROCESSING_FAILED', 'x');
    expect(err.name).toBe('ToolkitError');
    expect(typeof err.code).toBe('string');
  });
});
