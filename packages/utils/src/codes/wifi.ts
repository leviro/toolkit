/**
 * WiFi QR payload: the
 * `WIFI:T:<enc>;S:<ssid>;P:<pass>;H:<hidden>;;` shape and escaping of the
 * five special characters the format reserves (`\`, `;`,
 * `,`, `:`, `"`), with typed validation.
 */

import { ToolkitError } from '@leviro/toolkit-core';

export type WifiEncryption = 'WPA' | 'WEP' | 'nopass';

/**
 * The format's escape rule: every occurrence of
 * `\`, `;`, `,`, `:`, or `"` is backslash-escaped. An unescaped `;` in an
 * SSID would truncate the payload and hand scanners the wrong network name —
 * this escaping is injection defence, not tidiness.
 */
const esc = (s: string): string => s.replace(/([\\;,:"])/g, '\\$1');

export interface WifiQrOptions {
  /** Network name. Non-empty. */
  ssid: string;
  /** Network password. Required (may be empty string) unless encryption is `nopass`. */
  password?: string;
  /** Security type. Default 'WPA'. */
  encryption?: WifiEncryption;
  /** Mark the network as hidden (`H:true`). Default false. */
  hidden?: boolean;
}

/** Build the `WIFI:…;;` payload a QR scanner understands. */
export function wifiQrPayload(options: WifiQrOptions): string {
  if (!options || typeof options !== 'object') {
    throw new ToolkitError('INVALID_INPUT', 'wifiQrPayload: expected an options object.');
  }
  const { ssid, encryption = 'WPA', hidden = false } = options;
  // Read `password` BEFORE any destructuring default: `password = ''` would
  // make the "WPA requires a password" guard below dead code, and a WPA
  // network silently encoded with an empty key is a scanner reading the
  // wrong thing.
  const password = options.password;
  if (typeof ssid !== 'string' || ssid.length === 0) {
    throw new ToolkitError('INVALID_INPUT', 'wifiQrPayload: ssid must be a non-empty string.');
  }
  if (encryption !== 'WPA' && encryption !== 'WEP' && encryption !== 'nopass') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `wifiQrPayload: unknown encryption ${String(encryption)}.`,
    );
  }
  if (encryption !== 'nopass' && typeof password !== 'string') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `wifiQrPayload: encryption ${encryption} requires a string password option (empty string for an empty key).`,
    );
  }
  const p = encryption === 'nopass' ? '' : `P:${esc(password ?? '')};`;
  return `WIFI:T:${encryption};S:${esc(ssid)};${p}${hidden ? 'H:true;' : ''};`;
}
