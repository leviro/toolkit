/**
 * Password generator: fixed charsets, rejection-sampled picks, and an
 * entropy report via `uniformPickEntropyBits`. Typed `ToolkitError`
 * validation, a length budget, and an optional
 * exclude-ambiguous rule (off by default).
 */

import { ToolkitError } from '@leviro/toolkit-core';
import { assertOptionsObject } from '../options.js';
import {
  type EntropyBand,
  entropyBand,
  formatEntropyBits,
  uniformPickEntropyBits,
} from './entropy.js';
import { randomIndex } from './random.js';

export const UPPERCASE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const LOWERCASE = 'abcdefghijklmnopqrstuvwxyz';
export const DIGITS = '0123456789';
export const SYMBOLS = '!@#$%^&*()_+-=[]{}|;:,.<>?';

/**
 * Characters commonly confused across fonts and read aloud — excluded only
 * when `excludeAmbiguous` is set. This set is a Toolkit addition; it is deliberately conservative: the seven characters
 * everyone agrees on, not a linguistics paper.
 */
export const AMBIGUOUS = 'Il1|O0';

export interface GeneratePasswordOptions {
  /** Password length. Integer in [4, 1024]. Default 16. */
  length?: number;
  useUppercase?: boolean;
  useLowercase?: boolean;
  useNumbers?: boolean;
  useSymbols?: boolean;
  /** Drop visually ambiguous characters (see AMBIGUOUS) from the chosen charsets. Default false. */
  excludeAmbiguous?: boolean;
}

export interface GeneratedPassword {
  password: string;
  length: number;
  /** Size of the charset actually drawn from. */
  alphabetSize: number;
  /** Exact entropy: length * log2(alphabetSize), floored for display. */
  entropyBits: number;
  entropyBand: EntropyBand;
}

/** Default length budget. A UI may clamp 8–50; a library may go wider, but never unbounded. */
export const MAX_PASSWORD_LENGTH = 1024;

export function generatePassword(options: GeneratePasswordOptions = {}): GeneratedPassword {
  assertOptionsObject(options, 'generatePassword');
  const {
    length = 16,
    useUppercase = true,
    useLowercase = true,
    useNumbers = true,
    useSymbols = true,
    excludeAmbiguous = false,
  } = options;

  if (!Number.isInteger(length) || length < 4 || length > MAX_PASSWORD_LENGTH) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `generatePassword: length must be an integer in [4, ${String(MAX_PASSWORD_LENGTH)}], got ${String(length)}.`,
    );
  }

  const strip = (chars: string): string =>
    excludeAmbiguous ? [...chars].filter((c) => !AMBIGUOUS.includes(c)).join('') : chars;

  let charset = '';
  if (useUppercase) charset += strip(UPPERCASE);
  if (useLowercase) charset += strip(LOWERCASE);
  if (useNumbers) charset += strip(DIGITS);
  if (useSymbols) charset += strip(SYMBOLS);

  if (charset === '') {
    throw new ToolkitError(
      'INVALID_INPUT',
      'generatePassword: select at least one character set (excludeAmbiguous emptied them all?).',
    );
  }

  let password = '';
  for (let i = 0; i < length; i++) {
    password += charset[randomIndex(charset.length)];
  }

  const entropyBits = uniformPickEntropyBits(length, charset.length);
  return {
    password,
    length,
    alphabetSize: charset.length,
    entropyBits,
    entropyBand: entropyBand(entropyBits),
  };
}

/** Convenience: just the entropy numbers for a charset choice, no draw. */
export function passwordEntropy(
  length: number,
  alphabetSize: number,
): {
  entropyBits: number;
  displayBits: number;
  band: EntropyBand;
} {
  const entropyBits = uniformPickEntropyBits(length, alphabetSize);
  return {
    entropyBits,
    displayBits: formatEntropyBits(entropyBits),
    band: entropyBand(entropyBits),
  };
}
