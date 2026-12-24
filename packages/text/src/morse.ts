/**
 * Morse code codec (text only).
 *
 * the same
 * character map, the same word separator (` / ` on encode, `/` on decode),
 * and the same forgiving decode — characters with no Morse representation on
 * encode and codes with no character on decode are DROPPED silently, exactly
 * as the component does. The component's WebAudio playback is deliberately
 * NOT ported (browser-only concern; toolkit logic stays pure).
 *
 * Round-trip note: because unsupported characters are dropped in both
 * directions, `morseDecode(morseEncode(x)) === x` holds only for text whose
 * characters are all in the map (A–Z, 0–9, and the punctuation set). Arabic
 * text has no Morse representation and encodes to an empty string.
 */
import {
  enforceOutputChars,
  enforceTextChars,
  type LimitsInput,
  requireOptionsObject,
  requireString,
  resolveTextLimits,
} from './limits.js';

const MAP: ReadonlyMap<string, string> = new Map(
  Object.entries({
    A: '.-',
    B: '-...',
    C: '-.-.',
    D: '-..',
    E: '.',
    F: '..-.',
    G: '--.',
    H: '....',
    I: '..',
    J: '.---',
    K: '-.-',
    L: '.-..',
    M: '--',
    N: '-.',
    O: '---',
    P: '.--.',
    Q: '--.-',
    R: '.-.',
    S: '...',
    T: '-',
    U: '..-',
    V: '...-',
    W: '.--',
    X: '-..-',
    Y: '-.--',
    Z: '--..',
    0: '-----',
    1: '.----',
    2: '..---',
    3: '...--',
    4: '....-',
    5: '.....',
    6: '-....',
    7: '--...',
    8: '---..',
    9: '----.',
    '.': '.-.-.-',
    ',': '--..--',
    '?': '..--..',
    "'": '.----.',
    '!': '-.-.--',
    '/': '-..-.',
    '(': '-.--.',
    ')': '-.--.-',
    '&': '.-...',
    ':': '---...',
    ';': '-.-.-.',
    '=': '-...-',
    '+': '.-.-.',
    '-': '-....-',
    _: '..--.-',
    '"': '.-..-.',
    $: '...-..-',
    '@': '.--.-.',
  }),
);

const REVERSE: ReadonlyMap<string, string> = new Map(
  [...MAP.entries()].map(([k, v]) => [v, k] as [string, string]),
);

export interface MorseOptions {
  limits?: LimitsInput;
}

/** Encode text to Morse: letters/digits/punctuation per the map, words
 * separated by ` / `. Unsupported characters are dropped. Whitespace-only
 * input yields `''`. */
export function morseEncode(text: string, options?: MorseOptions): string {
  requireString(text, 'text');
  requireOptionsObject(options, 'morseEncode');
  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(text, limits, 'morseEncode input');
  const trimmed = text.trim();
  if (!trimmed) return '';

  const words = trimmed.split(/\s+/);
  const chunks: string[] = [];
  let outChars = 0;
  for (let wi = 0; wi < words.length; wi++) {
    if (wi > 0) {
      outChars += 3;
      enforceOutputChars(outChars, limits, 'morseEncode output');
      chunks.push(' / ');
    }
    const upper = (words[wi] as string).toUpperCase();
    let hasChar = false;
    for (let ci = 0; ci < upper.length; ci++) {
      const code = MAP.get(upper[ci] as string);
      if (!code) continue;
      const needed = (hasChar ? 1 : 0) + code.length;
      outChars += needed;
      enforceOutputChars(outChars, limits, 'morseEncode output');
      if (hasChar) chunks.push(' ');
      chunks.push(code);
      hasChar = true;
    }
  }
  return chunks.join('');
}

/** Decode Morse to text: codes separated by spaces, words by `/`. Unknown
 * codes decode to nothing (dropped). */
export function morseDecode(text: string, options?: MorseOptions): string {
  requireString(text, 'text');
  requireOptionsObject(options, 'morseDecode');
  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(text, limits, 'morseDecode input');
  const trimmed = text.trim();
  if (!trimmed) return '';

  const words = trimmed.split('/');
  const chunks: string[] = [];
  let outChars = 0;
  for (let wi = 0; wi < words.length; wi++) {
    if (wi > 0) {
      outChars += 1;
      enforceOutputChars(outChars, limits, 'morseDecode output');
      chunks.push(' ');
    }
    const codes = (words[wi] as string).trim().split(/\s+/);
    for (const c of codes) {
      const ch = REVERSE.get(c);
      if (!ch) continue;
      outChars += ch.length;
      enforceOutputChars(outChars, limits, 'morseDecode output');
      chunks.push(ch);
    }
  }
  return chunks.join('');
}
