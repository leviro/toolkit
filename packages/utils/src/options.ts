import { ToolkitError } from '@leviro/toolkit-core';

/** Validate an options/config object argument, failing closed with `INVALID_INPUT`. */
export function assertOptionsObject(value: unknown, fnName: string, required = false): void {
  if (value === undefined && !required) return;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    const kind = value === null ? 'null' : Array.isArray(value) ? 'an array' : typeof value;
    throw new ToolkitError('INVALID_INPUT', `${fnName}: expected an options object, got ${kind}.`);
  }
}
