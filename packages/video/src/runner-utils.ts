import { ToolkitError, throwIfAborted } from '@leviro/toolkit-core';

const EXT_PATTERN = /^[A-Za-z0-9]{1,5}$/;
const INPUT_TOKEN = '%input%';
const OUTPUT_TOKEN = '%output%';
const RUNNER_OWNED_FLAGS = new Set([
  '-fs',
  '-progress',
  '-nostats',
  '-hide_banner',
  '-nostdin',
  '-y',
  '-n',
]);

export interface ValidatedRunnerDefaults {
  maxInputBytes?: number;
  maxOutputBytes?: number;
  timeoutMs?: number;
}

export interface PreparedRun {
  inputExt: string;
  outputExt: string;
  maxInputBytes: number;
  maxOutputBytes: number;
  timeoutMs?: number;
  planArgs: readonly string[];
}

export function assertPlainObject(value: unknown, label: string): void {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ToolkitError('INVALID_INPUT', `${label} must be a plain object.`);
  }
}

export function assertPositiveSafeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `${label} must be a positive safe integer, got ${String(value)}.`,
      { details: { label } },
    );
  }
  return value;
}

export function assertNonNegativeSafeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `${label} must be a non-negative safe integer, got ${String(value)}.`,
      { details: { label } },
    );
  }
  return value;
}

export function validateExt(ext: unknown, label: string): string {
  if (typeof ext !== 'string' || !EXT_PATTERN.test(ext)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `${label} must match /^[A-Za-z0-9]{1,5}$/, got ${JSON.stringify(String(ext))}.`,
      { details: { label } },
    );
  }
  return ext.toLowerCase();
}

export function validateAbortSignal(signal: unknown): void {
  if (signal === undefined) return;
  if (typeof AbortSignal === 'function') {
    if (!(signal instanceof AbortSignal)) {
      throw new ToolkitError('INVALID_INPUT', 'signal must be an AbortSignal.');
    }
    return;
  }
  if (
    typeof signal !== 'object' ||
    signal === null ||
    typeof (signal as AbortSignal).aborted !== 'boolean' ||
    typeof (signal as AbortSignal).addEventListener !== 'function' ||
    typeof (signal as AbortSignal).removeEventListener !== 'function'
  ) {
    throw new ToolkitError('INVALID_INPUT', 'signal must be an AbortSignal.');
  }
}

export function validateRunnerDefaults(defaults: unknown): ValidatedRunnerDefaults {
  if (defaults === undefined) return {};
  assertPlainObject(defaults, 'defaults');
  const d = defaults as Record<string, unknown>;
  const validated: ValidatedRunnerDefaults = {};
  if (d.maxInputBytes !== undefined) {
    validated.maxInputBytes = assertPositiveSafeInt(d.maxInputBytes, 'defaults.maxInputBytes');
  }
  if (d.maxOutputBytes !== undefined) {
    validated.maxOutputBytes = assertPositiveSafeInt(d.maxOutputBytes, 'defaults.maxOutputBytes');
  }
  if (d.timeoutMs !== undefined) {
    validated.timeoutMs = assertPositiveSafeInt(d.timeoutMs, 'defaults.timeoutMs');
  }
  return validated;
}

function validatePlan(plan: unknown): { args: readonly string[]; outputExt?: string } {
  assertPlainObject(plan, 'plan');
  const p = plan as Record<string, unknown>;
  if (!Array.isArray(p.args) || p.args.length === 0) {
    throw new ToolkitError('INVALID_INPUT', 'plan.args must be a non-empty array of strings.');
  }

  let inputIdx = -1;
  let outputIdx = -1;
  for (let i = 0; i < p.args.length; i++) {
    const arg = p.args[i];
    if (typeof arg !== 'string' || arg.length === 0 || arg.includes('\0')) {
      throw new ToolkitError(
        'INVALID_INPUT',
        'plan.args entries must be non-empty strings without NUL bytes.',
      );
    }
    if (arg === INPUT_TOKEN) {
      if (inputIdx !== -1) {
        throw new ToolkitError(
          'INVALID_INPUT',
          'plan.args must contain exactly one %input% token.',
        );
      }
      inputIdx = i;
    } else if (arg === OUTPUT_TOKEN) {
      if (outputIdx !== -1) {
        throw new ToolkitError(
          'INVALID_INPUT',
          'plan.args must contain exactly one %output% token.',
        );
      }
      outputIdx = i;
    } else if (arg.includes(INPUT_TOKEN) || arg.includes(OUTPUT_TOKEN)) {
      throw new ToolkitError(
        'INVALID_INPUT',
        'plan.args tokens %input% and %output% must appear as standalone arguments.',
      );
    } else if (RUNNER_OWNED_FLAGS.has(arg)) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `plan.args must not include runner-owned flag ${JSON.stringify(arg)}.`,
      );
    }
  }

  if (inputIdx <= 0 || p.args[inputIdx - 1] !== '-i') {
    throw new ToolkitError(
      'INVALID_INPUT',
      'plan.args must contain -i immediately followed by %input%.',
    );
  }
  for (let i = 0; i < p.args.length; i++) {
    if (p.args[i] === '-i' && i !== inputIdx - 1) {
      throw new ToolkitError(
        'INVALID_INPUT',
        'plan.args must contain only one -i input specifier (immediately before %input%).',
      );
    }
  }
  if (outputIdx !== p.args.length - 1 || outputIdx <= inputIdx) {
    throw new ToolkitError(
      'INVALID_INPUT',
      'plan.args must end with a single %output% token after %input%.',
    );
  }

  const outputExt =
    p.outputExt !== undefined ? validateExt(p.outputExt, 'plan.outputExt') : undefined;
  return { args: p.args as readonly string[], outputExt };
}

export function validateAndPrepareRun(
  runOptions: unknown,
  defaults: ValidatedRunnerDefaults,
  defaultMaxInputBytes: number,
  defaultMaxOutputBytes: number,
): PreparedRun {
  assertPlainObject(runOptions, 'runOptions');
  const opts = runOptions as Record<string, unknown>;
  validateAbortSignal(opts.signal);
  throwIfAborted(opts.signal as AbortSignal | undefined);

  if (opts.onProgress !== undefined && typeof opts.onProgress !== 'function') {
    throw new ToolkitError('INVALID_INPUT', 'onProgress must be a function.');
  }

  const inputExt = validateExt(opts.inputExt, 'inputExt');
  const plan = validatePlan(opts.plan);
  const explicitOutputExt =
    opts.outputExt !== undefined ? validateExt(opts.outputExt, 'outputExt') : undefined;
  if (
    plan.outputExt !== undefined &&
    explicitOutputExt !== undefined &&
    plan.outputExt !== explicitOutputExt
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `outputExt (${explicitOutputExt}) conflicts with plan.outputExt (${plan.outputExt}).`,
      { details: { outputExt: explicitOutputExt, planOutputExt: plan.outputExt } },
    );
  }
  const outputExt = plan.outputExt ?? explicitOutputExt ?? inputExt;

  let limitMaxInput: number | undefined;
  let limitMaxOutput: number | undefined;
  if (opts.limits !== undefined) {
    assertPlainObject(opts.limits, 'limits');
    const lim = opts.limits as Record<string, unknown>;
    if (lim.maxInputBytes !== undefined) {
      limitMaxInput = assertPositiveSafeInt(lim.maxInputBytes, 'limits.maxInputBytes');
    }
    if (lim.maxOutputBytes !== undefined) {
      limitMaxOutput = assertPositiveSafeInt(lim.maxOutputBytes, 'limits.maxOutputBytes');
    }
  }

  const maxInputBytes = limitMaxInput ?? defaults.maxInputBytes ?? defaultMaxInputBytes;
  const maxOutputBytes = limitMaxOutput ?? defaults.maxOutputBytes ?? defaultMaxOutputBytes;
  const timeoutMs =
    opts.timeoutMs !== undefined
      ? assertPositiveSafeInt(opts.timeoutMs, 'timeoutMs')
      : defaults.timeoutMs;

  return {
    inputExt,
    outputExt,
    maxInputBytes,
    maxOutputBytes,
    timeoutMs,
    planArgs: plan.args,
  };
}

export function substitutePlanArgs(
  planArgs: readonly string[],
  inputName: string,
  outputName: string,
  maxOutputBytes: number,
): string[] {
  const limit = assertPositiveSafeInt(maxOutputBytes, 'maxOutputBytes');
  // Pass maxOutputBytes + 1 to -fs so any -fs-triggered stop (avio_tell >= N)
  // crosses maxOutputBytes and triggers LIMIT_EXCEEDED rather than returning
  // an exact-N truncated file. Omit -fs only at MAX_SAFE_INTEGER.
  const fsLimitArg = limit < Number.MAX_SAFE_INTEGER ? String(limit + 1) : undefined;
  const result: string[] = [];
  for (const arg of planArgs) {
    if (arg === INPUT_TOKEN) {
      result.push(inputName);
    } else if (arg === OUTPUT_TOKEN) {
      if (fsLimitArg !== undefined) {
        result.push('-fs', fsLimitArg, outputName);
      } else {
        result.push(outputName);
      }
    } else {
      result.push(arg);
    }
  }
  return result;
}

export function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
