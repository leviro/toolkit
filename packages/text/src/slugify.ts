/**
 * URL slug generation.
 *
 * Core behaviour: NFKD normalise, strip Latin combining marks (U+0300–U+036F),
 * optional lowercase, keep either `[a-zA-Z0-9]` or (optionally) the Arabic
 * block `[\u0600-\u06FF]`, replace runs of anything else with the separator,
 * collapse repeated separators, trim separators from the ends.
 *
 * Toolkit transformations vs the component:
 * - NO `RegExp` is built from caller input. The separator is collapsed
 *   with string logic instead, so there is no regex-compiler surface at all.
 * - `transliterate` option (new): map Arabic letters to a documented ASCII
 *   approximation BEFORE the allowed-character pass. Off by default; the
 *   component only offered keep/drop.
 * - `limits` budgets and typed errors.
 *
 * The transliteration table is heuristic and letters-only on purpose: Franco
 * numerals (3/5/7/2) would land in the slug as digits, which is never what a
 * URL wants. ع and ء (glottal stops) map to nothing, following common practice.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import {
  enforceOutputChars,
  enforceTextChars,
  type LimitsInput,
  requireBooleanOption,
  requireOptionsObject,
  requireString,
  resolveTextLimits,
} from './limits.js';

/** Latin combining diacritics stripped after NFKD (component: [̀-ͯ]). */
const COMBINING = /[̀-ͯ]/g;

/** Arabic letters → ASCII approximation for slug transliteration (Toolkit-new). */
const TRANSLIT: ReadonlyMap<string, string> = new Map(
  Object.entries({
    ا: 'a',
    أ: 'a',
    إ: 'e',
    آ: 'aa',
    ٱ: 'a',
    ء: '',
    ؤ: 'w',
    ئ: 'y',
    ب: 'b',
    ت: 't',
    ث: 'th',
    ج: 'g',
    ح: 'h',
    خ: 'kh',
    د: 'd',
    ذ: 'th',
    ر: 'r',
    ز: 'z',
    س: 's',
    ش: 'sh',
    ص: 's',
    ض: 'd',
    ط: 't',
    ظ: 'z',
    ع: '',
    غ: 'gh',
    ف: 'f',
    ق: 'q',
    ك: 'k',
    ل: 'l',
    م: 'm',
    ن: 'n',
    ه: 'h',
    ة: 'h',
    و: 'w',
    ى: 'a',
    ي: 'y',
    '؍': '',
    ـ: '', // tatweel — U+0640 is quoted for safety: not every consumer's grammar treats it as an identifier
  }),
);

export interface SlugifyOptions {
  /** Separator substituted for disallowed runs. Default `'-'`. */
  separator?: string;
  /** Lowercase the result. Default `true` (component default). */
  lower?: boolean;
  /** Keep Arabic letters `[\u0600-\u06FF]` in the slug. Default `false`. */
  keepArabic?: boolean;
  /**
   * Transliterate Arabic letters to an ASCII approximation before the
   * allowed-character pass. Takes precedence over `keepArabic`. Default
   * `false`. Toolkit-new; heuristic (see module note).
   */
  transliterate?: boolean;
  limits?: LimitsInput;
}

function isAllowed(ch: string, keepArabic: boolean): boolean {
  const c = ch.codePointAt(0) ?? 0;
  if ((c >= 0x61 && c <= 0x7a) || (c >= 0x41 && c <= 0x5a) || (c >= 0x30 && c <= 0x39)) {
    return true;
  }
  return keepArabic && c >= 0x0600 && c <= 0x06ff;
}

const SLUG_CHUNK = 16_384;
const MAX_NFKD_LOOKAHEAD = 1024;
const COMBINING_MARK = /^\p{M}/u;

function isSafeNfkdSplit(text: string, idx: number): boolean {
  if (idx <= 0 || idx >= text.length) return true;
  const code = text.charCodeAt(idx);
  if (code < 0x0300) return true;
  // Never split inside a UTF-16 surrogate pair.
  if (code >= 0xdc00 && code <= 0xdfff) return false;
  // Never split before Hangul Jamo conjoining/compat characters.
  if (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0xa960 && code <= 0xa97f) ||
    (code >= 0xd7b0 && code <= 0xd7ff)
  ) {
    return false;
  }
  return !COMBINING_MARK.test(text.slice(idx, idx + 2));
}

/** KMP prefix table for matching prefixes of `separator` against its periodic extension. */
function buildPrefixTable(pattern: string): Int32Array {
  const m = pattern.length;
  const prefix = new Int32Array(m);
  let j = 0;
  for (let i = 1; i < m; i++) {
    const ch = pattern.charAt(i);
    while (j > 0 && pattern.charAt(j) !== ch) j = prefix[j - 1] ?? 0;
    if (pattern.charAt(j) === ch) j++;
    prefix[i] = j;
  }
  return prefix;
}

/**
 * KMP state after each length-`m` rotation of `pattern` (index `q` is the
 * state after consuming the rotation that ends just before phase `q`). Used
 * to fall back in O(1) amortized steps when a body unit breaks the periodic
 * trailing-suffix match, even when the deferred suffix spans many copies.
 */
function buildRotationStates(pattern: string, prefix: Int32Array): Int32Array {
  const m = pattern.length;
  const states = new Int32Array(m);
  let k = 0;
  for (let idx = 0; idx < 2 * m - 1; idx++) {
    const ch = pattern.charAt(idx % m);
    while (k > 0 && (k === m || pattern.charAt(k) !== ch)) {
      k = prefix[k - 1] ?? 0;
    }
    if (pattern.charAt(k) === ch) k++;
    const end = idx + 1;
    if (end >= m) {
      const q = end - m;
      if (q < m) states[q] = k;
    }
  }
  return states;
}

function buildBorderFlags(pattern: string, prefix: Int32Array): Uint8Array {
  const m = pattern.length;
  const flags = new Uint8Array(m + 1);
  flags[0] = 1;
  flags[m] = 1;
  let border = prefix[m - 1] ?? 0;
  while (border > 0) {
    flags[border] = 1;
    border = prefix[border - 1] ?? 0;
  }
  return flags;
}

export function slugify(text: string, options?: SlugifyOptions): string {
  requireString(text, 'text');
  requireOptionsObject(options, 'slugify');
  const separator = options?.separator === undefined ? '-' : options.separator;
  if (typeof separator !== 'string' || separator.length === 0) {
    throw new ToolkitError('INVALID_INPUT', 'slugify separator must be a non-empty string.', {
      details: { separator },
    });
  }
  const lower = requireBooleanOption(options?.lower, 'lower', true);
  const keepArabic = requireBooleanOption(options?.keepArabic, 'keepArabic', false);
  const transliterate = requireBooleanOption(options?.transliterate, 'transliterate', false);

  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(text, limits, 'slugify input');
  enforceTextChars(separator, limits, 'slugify separator');

  const sepHasAllowed = [...separator].some((c) => isAllowed(c, keepArabic));
  const sepLen = separator.length;
  const prefixTable = sepHasAllowed ? buildPrefixTable(separator) : new Int32Array(0);
  const rotationState = sepHasAllowed
    ? buildRotationStates(separator, prefixTable)
    : new Int32Array(0);
  const borderFlags = sepHasAllowed ? buildBorderFlags(separator, prefixTable) : new Uint8Array(0);
  const rawPeriod = sepLen - (prefixTable[sepLen - 1] ?? 0);
  const minPeriod = sepHasAllowed && sepLen % rawPeriod === 0 ? rawPeriod : sepLen;
  const chunks: string[] = [];
  let outChars = 0;
  let inRun = false;
  let pendingSep = false;

  // State for `sepHasAllowed`: leading separator runs are trimmed
  // incrementally before any output is charged. Once the leading trim has
  // diverged, the body keeps the longest suffix of the raw output that is a
  // prefix of `separator` repeated (compressed as a copy count + prefix
  // length) so final trailing trimming can remove exact `separator` repeats,
  // including periodic overlaps, without ever committing a suffix that may
  // still be trimmed. Unbounded amplification still aborts before allocation.
  let startedBody = false;
  let leadingLen = 0;
  let heldCopies = 0;
  let heldTailLen = 0;

  const commitStr = (str: string): void => {
    if (str.length === 0) return;
    const next = outChars + str.length;
    enforceOutputChars(next, limits, 'slugify output');
    outChars = next;
    chunks.push(str);
  };

  const commitCopies = (count: number): void => {
    if (count <= 0) return;
    const maxOutputChars = limits.maxOutputChars;
    const maxCopies = Math.floor((maxOutputChars - outChars) / sepLen);
    if (count > maxCopies) {
      const exceedCopies = maxCopies + 1;
      const raw = outChars + exceedCopies * sepLen;
      const reported = Number.isSafeInteger(raw) ? raw : Number.MAX_SAFE_INTEGER;
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `slugify output exceeds the output limit of ${maxOutputChars} characters.`,
        { details: { outputChars: reported, maxOutputChars } },
      );
    }
    const next = outChars + count * sepLen;
    outChars = next;
    chunks.push(separator.repeat(count));
  };

  const commitHeldPrefix = (prefixLength: number): void => {
    if (prefixLength <= 0) return;
    const fullCopies = Math.floor(prefixLength / sepLen);
    const remainder = prefixLength % sepLen;
    commitCopies(fullCopies);
    if (remainder > 0) commitStr(separator.slice(0, remainder));
  };

  const pushBodyUnit = (ch: string): void => {
    if (ch === separator.charAt(heldTailLen)) {
      if (heldTailLen === sepLen - 1) {
        heldCopies++;
        heldTailLen = 0;
      } else {
        heldTailLen++;
      }
      return;
    }

    const heldLength = heldCopies * sepLen + heldTailLen;
    let matched = 0;
    if (heldCopies === 0) {
      let state = heldTailLen;
      while (state > 0 && separator.charAt(state) !== ch) {
        state = prefixTable[state - 1] ?? 0;
      }
      if (separator.charAt(state) === ch) state++;
      matched = state;
    } else {
      let state = rotationState[heldTailLen] ?? 0;
      if (state === sepLen) state = prefixTable[sepLen - 1] ?? 0;
      while (state > 0 && separator.charAt(state) !== ch) {
        state = prefixTable[state - 1] ?? 0;
      }
      if (separator.charAt(state) === ch) state++;
      matched = state;
    }

    if (matched === 0) {
      commitHeldPrefix(heldLength);
      heldCopies = 0;
      heldTailLen = 0;
      commitStr(ch);
      return;
    }
    const retained = matched - 1;
    commitHeldPrefix(heldLength - retained);
    if (matched === sepLen) {
      heldCopies = 1;
      heldTailLen = 0;
    } else {
      heldCopies = 0;
      heldTailLen = matched;
    }
  };

  const pushLeadingUnit = (ch: string): void => {
    if (!startedBody) {
      if (ch === separator.charAt(leadingLen)) {
        leadingLen++;
        if (leadingLen === sepLen) leadingLen = 0;
        return;
      }
      startedBody = true;
      heldCopies = 0;
      heldTailLen = leadingLen;
      leadingLen = 0;
      pushBodyUnit(ch);
      return;
    }
    pushBodyUnit(ch);
  };

  const pushAllowedPiece = (piece: string): void => {
    for (let j = 0; j < piece.length; j++) {
      pushLeadingUnit(piece.charAt(j));
    }
  };

  const emitAllowedSeparator = (): void => {
    if (!startedBody) {
      // Feeding a full separator from a pending leading prefix keeps the
      // leading state unchanged without divergence when both the pending
      // prefix and its complement are borders of the separator.
      if (
        leadingLen === 0 ||
        (borderFlags[leadingLen] === 1 && borderFlags[sepLen - leadingLen] === 1)
      ) {
        return;
      }
      for (let j = 0; j < sepLen; j++) {
        pushLeadingUnit(separator.charAt(j));
      }
      return;
    }
    if (heldTailLen % minPeriod === 0) {
      heldCopies++;
      return;
    }
    for (let j = 0; j < sepLen; j++) {
      pushBodyUnit(separator.charAt(j));
    }
  };

  for (let i = 0; i < text.length; ) {
    let end = Math.min(text.length, i + SLUG_CHUNK);
    const maxEnd = Math.min(text.length, end + MAX_NFKD_LOOKAHEAD);
    while (end < maxEnd && !isSafeNfkdSplit(text, end)) end++;
    if (end < text.length) {
      const code = text.charCodeAt(end);
      if (code >= 0xdc00 && code <= 0xdfff) end++;
    }
    let s = text.slice(i, end).normalize('NFKD').replace(COMBINING, '');
    if (lower) s = s.toLowerCase();
    i = end;

    for (const rawCh of s) {
      const piece = transliterate ? (TRANSLIT.get(rawCh) ?? rawCh) : rawCh;
      for (const ch of piece) {
        if (isAllowed(ch, keepArabic)) {
          if (sepHasAllowed) {
            pushAllowedPiece(ch);
          } else {
            const prefix = pendingSep ? separator : '';
            outChars += prefix.length + ch.length;
            enforceOutputChars(outChars, limits, 'slugify output');
            if (pendingSep) {
              chunks.push(separator);
              pendingSep = false;
            }
            chunks.push(ch);
          }
          inRun = false;
        } else if (!inRun) {
          if (sepHasAllowed) {
            emitAllowedSeparator();
          } else if (outChars > 0) {
            pendingSep = true;
          }
          inRun = true;
        }
      }
    }
  }

  if (sepHasAllowed) {
    if (!startedBody) {
      if (leadingLen > 0) commitStr(separator.slice(0, leadingLen));
    } else {
      const heldLength = heldCopies * sepLen + heldTailLen;
      if (heldLength > 0) {
        if (heldTailLen % minPeriod === 0) {
          commitHeldPrefix(heldTailLen);
        } else {
          commitHeldPrefix(heldLength);
        }
      }
    }
  }
  return chunks.join('');
}
