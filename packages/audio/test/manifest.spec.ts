import { describe, expect, it } from 'vitest';
import { manifest } from '../src/manifest.js';

describe('manifest', () => {
  it('describes every audio builder', () => {
    const ids = manifest.map((d) => d.id);
    expect(ids).toEqual(['audio.trim', 'audio.extract', 'audio.convert', 'audio.voiceNote']);
  });

  it('every descriptor is pure, versioned, and runtime-tagged', () => {
    for (const d of manifest) {
      expect(d.pure).toBe(true);
      expect(d.package).toBe('@leviro/toolkit-audio');
      expect(d.version).toBe('0.1.0');
      expect(d.runtimes).toContain('browser');
      expect(d.runtimes).toContain('node');
      expect(d.inputSchema?.type).toBe('object');
    }
  });
});
