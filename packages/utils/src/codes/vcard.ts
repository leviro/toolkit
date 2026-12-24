/**
 * vCard 3.0 builder: the standard field set, one escape function, and a
 * "name or phone required" rule. Hardening:
 *
 * - **CRLF line endings.** The vCard
 *   spec (RFC 6350 lineage, and what every phone importer actually expects)
 *   requires CRLF, not bare `\n`. Pinned by tests.
 * - **Escaping covers `\r` too.** Escaping `\n` but not `\r` lets a
 *   value carrying CRLF terminate a property line early —
 *   classic vCard injection. Both are escaped to literal `\n` / `\r`.
 * - Empty/missing fields are typed `INVALID_INPUT`, not an empty string.
 */

import { ToolkitError } from '@leviro/toolkit-core';

/** Escape vCard special characters: `\`, `;`, `,` and both newline forms. */
const escv = (s: string): string =>
  s
    .replace(/([\\;,])/g, '\\$1')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');

export interface VCardFields {
  firstName?: string;
  lastName?: string;
  phone?: string;
  email?: string;
  org?: string;
  title?: string;
  website?: string;
  address?: string;
}

function optStr(fields: VCardFields, key: keyof VCardFields): string {
  const v = fields[key];
  if (v === undefined) return '';
  if (typeof v !== 'string') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `buildVCard: ${key} must be a string, got ${v === null ? 'null' : typeof v}.`,
    );
  }
  return v.trim();
}

/**
 * Build a vCard 3.0 string (CRLF-terminated lines, `END:VCARD` last).
 * At least a name (first or last) or a phone number is required.
 */
export function buildVCard(fields: VCardFields): string {
  if (!fields || typeof fields !== 'object') {
    throw new ToolkitError('INVALID_INPUT', 'buildVCard: expected a fields object.');
  }
  const first = optStr(fields, 'firstName');
  const last = optStr(fields, 'lastName');
  const phone = optStr(fields, 'phone');
  const name = `${first} ${last}`.trim();
  if (!name && !phone) {
    throw new ToolkitError(
      'INVALID_INPUT',
      'buildVCard: provide at least a name or a phone number.',
    );
  }

  const lines: string[] = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `N:${escv(last)};${escv(first)};;;`,
    `FN:${escv(name || phone)}`,
  ];
  const org = optStr(fields, 'org');
  const title = optStr(fields, 'title');
  const email = optStr(fields, 'email');
  const website = optStr(fields, 'website');
  const address = optStr(fields, 'address');

  if (org) lines.push(`ORG:${escv(org)}`);
  if (title) lines.push(`TITLE:${escv(title)}`);
  if (phone) lines.push(`TEL;TYPE=CELL:${escv(phone)}`);
  if (email) lines.push(`EMAIL:${escv(email)}`);
  if (website) lines.push(`URL:${escv(website)}`);
  if (address) lines.push(`ADR;TYPE=WORK:;;${escv(address)};;;;`);
  lines.push('END:VCARD');

  return lines.join('\r\n');
}
