/**
 * Text statistics.
 *
 * Counting semantics ported byte-for-byte from Toolbay's `WordCounter` tool
 * (see PROVENANCE.md): words are whitespace-separated after trimming,
 * sentences split on runs of `.!?` (Arabic full stop `۔` and `؟` are NOT
 * sentence terminators here — same as Toolbay), paragraphs are blank-line
 * separated blocks. `readingTimeSec` is new in Toolkit (not in Toolbay) and
 * is documented as an estimate at a caller-configurable rate.
 */
import { enforceCharLimit } from './markdown-whatsapp.js';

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
  enforceCharLimit(text, options?.maxChars);
  const wpm =
    options?.readingWpm && options.readingWpm > 0 ? options.readingWpm : DEFAULT_READING_WPM;

  const characters = text.length;
  const words = text
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0).length;
  const sentences = text.split(/[.!?]+/).filter((sentence) => sentence.trim().length > 0).length;
  const paragraphs = text.split(/\n+/).filter((para) => para.trim().length > 0).length;

  // Rounded up so a partial minute still shows as a minute; zero text is zero.
  const readingTimeSec = words === 0 ? 0 : Math.ceil((words / wpm) * 60);

  return { words, characters, sentences, paragraphs, readingTimeSec };
}
