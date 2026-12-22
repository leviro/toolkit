/**
 * Filename sanitization for user-visible output names.
 *
 * Ported from Toolbay's `apps/api/src/common/storage/download-name.ts`
 * (see PROVENANCE.md): `node:path` replaced with a hand-rolled basename /
 * extname that treats both `/` and `\` as separators (the original relied on
 * `path.basename` after normalizing backslashes anyway), and the storage-URL
 * helpers (`downloadUrl`, `sanitizeDisplayName`) stay with the server because
 * they are Express-route specific.
 *
 * Two names for one file: the key it is stored under, and the name the user
 * sees. The key stays opaque; this module decides the label.
 */

/**
 * Punctuation a filename should never carry: the Windows reserved set, both
 * path separators, and the two characters that delimit a header parameter.
 */
const RESERVED = new Set(['<', '>', ':', '"', '/', '\\', '|', '?', '*', ';']);

/** Long enough for any real document name, short of every filesystem limit. */
const MAX_STEM = 100;

/** Last path component, treating `/` and `\` as separators. */
function basename(value: string): string {
  const normalized = value.replace(/\\/g, '/');
  const index = normalized.lastIndexOf('/');
  return index === -1 ? normalized : normalized.slice(index + 1);
}

/** Extension with its dot, or `''`. Mirrors `path.extname` for our purposes. */
function extname(value: string): string {
  const base = basename(value);
  const dot = base.lastIndexOf('.');
  // A leading dot is the whole name's punctuation (".gitignore"), not an extension.
  if (dot <= 0) return '';
  return base.slice(dot);
}

/**
 * The user's name for their file, with the extension and any directory
 * component removed.
 *
 * Returns `''` when nothing usable survives, which is the caller's signal to
 * fall back to a generic name rather than produce `-merged.pdf`.
 */
export function sourceStem(original: string | undefined | null): string {
  if (!original) return '';
  // Backslashes count as separators even on POSIX: a browser is entitled to
  // put a full Windows path in an upload's `originalname`, and without this
  // `C:\Users\me\report.pdf` came out as `C Users me report`.
  const base = basename(String(original));
  return tidy(base.slice(0, base.length - extname(base).length));
}

export interface SanitizeFilenameOptions {
  /** What we did to the file, e.g. `'merged'` or `'split'`. */
  suffix?: string;
  /** Extension of the bytes actually being delivered, e.g. `'.pdf'`. */
  ext?: string;
  /** Generic name used when nothing usable survives. Defaults to `'download'`. */
  fallback?: string;
  /**
   * Whether the input is a filename or free text.
   *
   * `'filename'` (default) strips the extension — and an app called `Acme
   * v2.0` has `.0` as its extension as far as this is concerned, so a title
   * run through the filename path silently becomes `Acme v2`. Anything the
   * user *typed* rather than *uploaded* wants `'text'`.
   */
  from?: 'filename' | 'text';
}

/**
 * Build the name the user will see: their own file name, what we did to it,
 * and the extension of what they are actually getting.
 *
 * `sanitizeFilename('../../عقد الإيجار 2026.pdf', { suffix: 'split', ext: '.pdf' })`
 *   → `'عقد الإيجار 2026-split.pdf'`
 *
 * The suffix is not decoration. Without it the merged copy of `contract.pdf`
 * is also called `contract.pdf`, so it lands next to the original as
 * `contract (1).pdf` and the two become impossible to tell apart.
 */
export function sanitizeFilename(
  original: string | undefined | null,
  options?: SanitizeFilenameOptions,
): string {
  const opts = options ?? {};
  const fallback = tidy(opts.fallback ?? '') || 'download';
  const source = opts.from === 'text' ? tidy(original ?? '') : sourceStem(original);
  const ext = normaliseExt(opts.ext ?? '');

  // No usable source name: the fallback becomes the whole name, and the suffix
  // is dropped. The suffix describes what we did to *their* file — appending it
  // to a stand-in produces `merged-merged.pdf`, which reads like a bug because
  // it is one.
  if (!source) return `${fallback}${ext}`;

  const suffix = opts.suffix ? tidy(opts.suffix) : '';
  return `${clamp(suffix ? `${source}-${suffix}` : source) || fallback}${ext}`;
}

/**
 * Strip what a filename must not contain and collapse what it should not.
 *
 * Written as a scan rather than a character-class regex on purpose: the class
 * would have to contain literal control characters, which is unreadable in a
 * diff and easy to mangle in an editor that trims them.
 *
 * The leading/trailing `[\s.]` trims are scans too, not `/^[\s.]+/` and
 * `/[\s.]+$/`: CodeQL's js/polynomial-redos is right about the anchored pair —
 * on a string of n tabs followed by a non-matching character, the engine tries
 * every start position inside the tab run and backtracks each one in O(n), so
 * `/[\s.]+$/` is O(n²). The scans below are linear by construction.
 */
const TRIMMABLE = (ch: string): boolean => ch === '.' || /\s/.test(ch);

/**
 * Leading dots hide the file on Unix; the trailing trim exists because trailing
 * dots and spaces are silently dropped by Windows, which turns two distinct
 * names into one. Both trims cover whitespace and dots in a single linear scan.
 */
function trimLeadingDotsAndSpace(value: string): string {
  let start = 0;
  while (start < value.length && TRIMMABLE(value[start]!)) start++;
  return start === 0 ? value : value.slice(start);
}

function trimTrailingDotsAndSpace(value: string): string {
  let end = value.length;
  while (end > 0 && TRIMMABLE(value[end - 1]!)) end--;
  return end === value.length ? value : value.slice(0, end);
}

function tidy(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    const isControl = code < 0x20 || (code >= 0x7f && code <= 0x9f);
    out += isControl || RESERVED.has(ch) ? ' ' : ch;
  }
  return trimTrailingDotsAndSpace(trimLeadingDotsAndSpace(out.replace(/\s+/g, ' ')));
}

/** Cap the stem well short of any filesystem's per-name limit. */
function clamp(stem: string): string {
  if (stem.length <= MAX_STEM) return stem;
  return trimTrailingDotsAndSpace(stem.slice(0, MAX_STEM));
}

function normaliseExt(ext: string): string {
  const cleaned = tidy(ext.startsWith('.') ? ext.slice(1) : ext).toLowerCase();
  return cleaned ? `.${cleaned}` : '';
}
