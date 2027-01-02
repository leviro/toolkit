import { describe, expect, it } from 'vitest';
import {
  decodeBuffer,
  decodeHtmlEntities,
  decodeText,
  detectCharset,
  repairMojibake,
  stripHtml,
} from '../src/decode.js';

describe('decodeHtmlEntities', () => {
  it('decodes decimal, hex, and named HTML entities', () => {
    expect(decodeHtmlEntities('&#1575;&#1604; &quot;hi&quot; &amp; &#x627;')).toBe('ال "hi" & ا');
    expect(
      decodeHtmlEntities('&lt;a&gt; &apos;x&apos; &nbsp; &mdash;&ndash;&hellip;&laquo;&raquo;'),
    ).toBe("<a> 'x'   —–…«»");
    expect(
      decodeHtmlEntities('&ldquo;a&rdquo;&lsquo;b&rsquo;&middot;&bull;&copy;&reg;&trade;'),
    ).toBe('“a”‘b’·•©®™');
    expect(decodeHtmlEntities('&deg;&euro;&pound;&times;&divide;')).toBe('°€£×÷');
    expect(decodeHtmlEntities('&AMP; &Quot; &#X1F600;')).toBe('& " 😀');
  });

  it('leaves unknown entities, out-of-range code points, and prototype names untouched', () => {
    expect(decodeHtmlEntities('&unknown; &constructor; &#9999999; &#x110000;')).toBe(
      '&unknown; &constructor; &#9999999; &#x110000;',
    );
    expect(decodeHtmlEntities('no entities here')).toBe('no entities here');
  });

  it('validates input and limits', () => {
    expect(() => decodeHtmlEntities(null as never)).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => decodeHtmlEntities('&amp;'.repeat(20), { maxChars: 10 })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });
});

describe('repairMojibake', () => {
  it('recovers Arabic and UTF-8 text mis-decoded as Latin-1', () => {
    const arabic = 'مرحبا بالعالم';
    const garbled = Buffer.from(arabic, 'utf8').toString('latin1');
    expect(repairMojibake(garbled)).toBe(arabic);
  });

  it('leaves valid Arabic, ASCII, and already-valid Latin text untouched', () => {
    expect(repairMojibake('مرحبا بالعالم')).toBe('مرحبا بالعالم');
    expect(repairMojibake('Hello world 123')).toBe('Hello world 123');
    expect(repairMojibake('café naïve')).toBe('café naïve');
  });

  it('validates input and limits', () => {
    expect(() => repairMojibake(123 as never)).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => repairMojibake('a'.repeat(50), { maxChars: 10 })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });
});

describe('decodeText', () => {
  it('runs escapes -> HTML entities -> mojibake -> noise-space collapse -> trim', () => {
    expect(decodeText('  \\u0645\\u0631\\u062d\\u0628\\u0627&nbsp;&amp;&nbsp;a\\/b  ')).toBe(
      'مرحبا & a/b',
    );
    const garbled = Buffer.from('مرحبا\u200f\u00a0\tبالعالم', 'utf8').toString('latin1');
    expect(decodeText(garbled)).toBe('مرحبا بالعالم');
  });

  it('collapses zero-width and bidi noise spaces', () => {
    expect(decodeText('a\u200b\u200f\u202a\ufeff\t  b')).toBe('a b');
  });
});

describe('detectCharset', () => {
  it('reads charset from Content-Type header first, then HTML <meta>, else utf-8', () => {
    expect(detectCharset('text/html; charset=windows-1256')).toBe('windows-1256');
    expect(detectCharset('text/html; charset="ISO-8859-6"')).toBe('iso-8859-6');
    expect(detectCharset('text/html', '<meta charset="windows-1256">')).toBe('windows-1256');
    expect(
      detectCharset(
        'text/html',
        '<meta http-equiv="Content-Type" content="text/html; charset=windows-1256">',
      ),
    ).toBe('windows-1256');
    // Header wins over meta
    expect(detectCharset('text/html; charset=utf-8', '<meta charset="windows-1256">')).toBe(
      'utf-8',
    );
    expect(detectCharset()).toBe('utf-8');
    expect(detectCharset('text/html', '<html><body>hi</body></html>')).toBe('utf-8');
  });

  it('stays linear on walls of unclosed <meta tags', () => {
    const wall = '<meta '.repeat(200_000);
    const started = performance.now();
    expect(detectCharset('', wall)).toBe('utf-8');
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

describe('decodeBuffer', () => {
  it('decodes UTF-8, windows-1256 (Arabic), and falls back to UTF-8 on unknown charsets', () => {
    const utf8Bytes = new TextEncoder().encode('مرحبا');
    expect(decodeBuffer(utf8Bytes, 'text/plain; charset=utf8')).toBe('مرحبا');
    expect(decodeBuffer(utf8Bytes.buffer, 'text/plain; charset=utf-8')).toBe('مرحبا');

    // windows-1256 bytes for "مرحبا" (م=0xe3, ر=0xd1, ح=0xcd, ب=0xc8, ا=0xc7)
    const win1256 = new Uint8Array([0xe3, 0xd1, 0xcd, 0xc8, 0xc7]);
    expect(decodeBuffer(win1256, 'text/html; charset=windows-1256')).toBe('مرحبا');

    // Sniffing <meta charset="windows-1256"> from the first 2 KB
    const metaPrefix = new TextEncoder().encode('<meta charset="windows-1256">');
    const htmlBytes = new Uint8Array(metaPrefix.length + win1256.length);
    htmlBytes.set(metaPrefix, 0);
    htmlBytes.set(win1256, metaPrefix.length);
    expect(decodeBuffer(htmlBytes, 'text/html')).toBe('<meta charset="windows-1256">مرحبا');

    // Unknown charset falls back to UTF-8
    expect(decodeBuffer(utf8Bytes, 'text/plain; charset=not-a-real-charset')).toBe('مرحبا');
  });

  it('validates input type and byte budget before decoding', () => {
    expect(() => decodeBuffer('not-bytes' as never)).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => decodeBuffer(new Uint8Array(100), 'text/plain', { maxBytes: 50 })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });
});

describe('stripHtml (Levix security-remediations suite + edge cases)', () => {
  it('drops scripts whatever the end tag looks like', () => {
    for (const end of ['</script>', '</script >', '</script\n>', '</SCRIPT foo>']) {
      expect(stripHtml(`<p>before</p><script>steal()${end}after`)).not.toContain('steal');
    }
    expect(stripHtml('<script>x()</script >after')).toContain('after');
  });

  it('costs linear time whatever the page leaves open', () => {
    for (const [name, page] of [
      ['unclosed script tags', '<script '.repeat(400_000)],
      ['unclosed comments', '<!--'.repeat(400_000)],
      ['unclosed tags', '<a '.repeat(400_000)],
      ['unclosed line breaks', '<br '.repeat(400_000)],
      ['near-miss closing tags', `<script>${'</scriptx'.repeat(400_000)}`],
    ] as const) {
      const started = performance.now();
      stripHtml(page);
      const ms = performance.now() - started;
      expect(ms, `${name}: ${ms.toFixed(0)} ms`).toBeLessThan(2000);
    }
  });

  it('matches every Levix edge-case assertion', () => {
    expect(stripHtml('<p>Hi</p><script>steal()')).toBe('Hi');
    expect(stripHtml('<p>Hi</p><!-- note')).toBe('Hi');
    expect(stripHtml('a < b')).toBe('a < b');
    expect(stripHtml('<script>const s = "</scripture>"; x();</script><p>Hello</p>')).toBe('Hello');
    expect(stripHtml('<p>one</p><p>two</p>two<br/>three')).toBe('one\n two\ntwo\nthree');
  });

  it('drops style/noscript, preserves empty <>, decodes entities, and collapses 3+ newlines', () => {
    expect(
      stripHtml('<style>body{color:red}</style><noscript>no js</noscript><p>ok &amp; a<>b</p>'),
    ).toBe('ok & a<>b');
    expect(stripHtml('<p>a</p><br><br><br><p>b</p>')).toBe('a\n\n b');
    expect(stripHtml('')).toBe('');
  });

  it('validates input and limits', () => {
    expect(() => stripHtml(null as never)).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => stripHtml('<p>hello</p>', { maxChars: 5 })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });
});
