/**
 * Text statistics.
 *
 * Counting semantics: words are whitespace-separated after trimming,
 * sentences split on runs of `.!?؟` (Arabic question mark `؟` ends a sentence
 * alongside Latin `.!?`; Urdu full stop `۔` is not a terminator — see
 * QUIRKS.md #3), paragraphs are blank-line separated blocks. `readingTimeSec`
 * is documented as an estimate at a caller-configurable rate.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import {
  enforceTextChars,
  type LimitsInput,
  requireString,
  resolveLegacyLimits,
} from './limits.js';

export interface TextStats {
  words: number;
  characters: number;
  sentences: number;
  paragraphs: number;
  /** Estimated reading time in seconds at `readingWpm` words per minute. */
  readingTimeSec: number;
}

export interface CountTextStatsOptions {
  /** Reading speed used for `readingTimeSec`. Default 200 wpm. */
  readingWpm?: number;
  maxChars?: number;
  limits?: LimitsInput;
}

/** Default reading speed for the estimate: ~200 wpm, the common print default. */
export const DEFAULT_READING_WPM = 200;

/**
 * Count words, characters, sentences, and paragraphs in any script.
 *
 * Works identically on Arabic, Latin, and mixed text — the word rule is
 * whitespace, not `[a-zA-Z]`, so an Arabic paragraph is not counted as zero
 * words the way an ASCII-only tokenizer would report.
 */
export function countTextStats(text: string, options?: CountTextStatsOptions): TextStats {
  requireString(text, 'text');
  const limits = resolveLegacyLimits(options, 'countTextStats');
  enforceTextChars(text, limits, 'countTextStats input');
  const rawWpm = options?.readingWpm;
  if (
    rawWpm !== undefined &&
    (typeof rawWpm !== 'number' || !Number.isFinite(rawWpm) || rawWpm <= 0)
  ) {
    throw new ToolkitError('INVALID_INPUT', 'readingWpm must be a positive finite number.', {
      details: { readingWpm: rawWpm },
    });
  }
  const wpm = rawWpm === undefined ? DEFAULT_READING_WPM : rawWpm;

  const characters = text.length;
  const words = text
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0).length;
  const sentences = text.split(/[.!?؟]+/).filter((sentence) => sentence.trim().length > 0).length;
  const paragraphs = text.split(/\n+/).filter((para) => para.trim().length > 0).length;

  // Rounded up so a partial minute still shows as a minute; zero text is zero.
  const readingTimeSec = words === 0 ? 0 : Math.ceil((words / wpm) * 60);

  return { words, characters, sentences, paragraphs, readingTimeSec };
}
