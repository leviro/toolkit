/**
 * `/manifest` + root barrel — the descriptor list must agree with the shipped
 * entries, and the root must re-export every PURE subpath while leaving the
 * engine-backed ones (qr, prayer-times) out.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as root from '../src/index.js';
import { UTILS_TOOL_DESCRIPTORS } from '../src/manifest.js';

const PACKAGE_JSON = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'),
) as { version: string };

describe('manifest — descriptors', () => {
  it('ids are unique and dotted', () => {
    const ids = UTILS_TOOL_DESCRIPTORS.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^utils\.[A-Za-z0-9.]+$/);
  });

  it('every descriptor carries package, version, runtimes and purity', () => {
    for (const d of UTILS_TOOL_DESCRIPTORS) {
      expect(d.package).toBe('@leviro/toolkit-utils');
      expect(d.version).toBe(PACKAGE_JSON.version);
      expect(d.runtimes.length).toBeGreaterThan(0);
      expect(typeof d.pure).toBe('boolean');
    }
  });

  it('only the engine-backed tools are impure', () => {
    const impure = UTILS_TOOL_DESCRIPTORS.filter((d) => !d.pure).map((d) => d.id);
    expect(impure).toEqual(['utils.qr.generate', 'utils.prayerTimes.calculate']);
  });

  it('covers every subpath family', () => {
    const families = new Set(UTILS_TOOL_DESCRIPTORS.map((d) => d.id.split('.')[1]));
    for (const f of [
      'crypto',
      'encoding',
      'codes',
      'qr',
      'dates',
      'calculators',
      'color',
      'prayerTimes',
    ]) {
      expect(families.has(f)).toBe(true);
    }
  });
});

describe('root barrel', () => {
  it('re-exports the pure subpaths', () => {
    expect(typeof root.generatePassword).toBe('function');
    expect(typeof root.hashText).toBe('function');
    expect(typeof root.base64Encode).toBe('function');
    expect(typeof root.wifiQrPayload).toBe('function');
    expect(typeof root.calculateAge).toBe('function');
    expect(typeof root.cronNextRun).toBe('function');
    expect(typeof root.calculateBmi).toBe('function');
    expect(typeof root.convertTemperature).toBe('function');
    expect(typeof root.hexToRgb).toBe('function');
    expect(typeof root.contrastRatio).toBe('function');
    expect(typeof root.ToolkitError).toBe('function');
  });

  it('does NOT export the engine-backed subpaths (opt-in by design)', () => {
    expect((root as Record<string, unknown>)['qrMatrix']).toBeUndefined();
    expect((root as Record<string, unknown>)['calculatePrayerTimes']).toBeUndefined();
  });
});
