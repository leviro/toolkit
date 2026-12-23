/**
 * Morse code codec (text only).
 *
 * Ported from Toolbay's `MorseCode.tsx` (see PROVENANCE.md): the same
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
import { enforceTextChars, type LimitsInput, requireString, resolveTextLimits } from './limits.js';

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
 * input yields `''` (component behaviour). */
export function morseEncode(text: string, options?: MorseOptions): string {
  requireString(text, 'text');
  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(text, limits, 'morseEncode input');
  if (!text.trim()) return '';
  return text
    .trim()
    .toUpperCase()
    .split(/\s+/)
    .map((w) =>
      w
        .split('')
        .map((c) => MAP.get(c) ?? '')
        .filter(Boolean)
        .join(' '),
    )
    .join(' / ');
}

/** Decode Morse to text: codes separated by spaces, words by `/`. Unknown
 * codes decode to nothing (dropped), as in the component. */
export function morseDecode(text: string, options?: MorseOptions): string {
  requireString(text, 'text');
  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(text, limits, 'morseDecode input');
  if (!text.trim()) return '';
  return text
    .trim()
    .split('/')
    .map((w) =>
      w
        .trim()
        .split(/\s+/)
        .map((c) => REVERSE.get(c) ?? '')
        .join(''),
    )
    .join(' ');
}
