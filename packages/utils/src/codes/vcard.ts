/**
 * vCard 3.0 builder — ported from Toolbay `VcardQr.tsx` (inventory #86):
 * same field set, same escape function, same "name or phone required" rule.
 * Toolkit fixes and hardens:
 *
 * - **CRLF line endings.** Toolbay joined its lines with bare `\n`; the vCard
 *   spec (RFC 6350 lineage, and what every phone importer actually expects)
 *   requires CRLF. This is a deliberate bug fix, pinned by tests.
 * - **Escaping covers `\r` too.** Toolbay escaped `\n` but not `\r`, so a
 *   value carrying CRLF could still terminate a property line early —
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

/**
 * Build a vCard 3.0 string (CRLF-terminated lines, `END:VCARD` last).
 * At least a name (first or last) or a phone number is required — same rule
 * as Toolbay's generator.
 */
export function buildVCard(fields: VCardFields): string {
  const first = (fields.firstName ?? '').trim();
  const last = (fields.lastName ?? '').trim();
  const phone = (fields.phone ?? '').trim();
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
  const org = (fields.org ?? '').trim();
  const title = (fields.title ?? '').trim();
  const email = (fields.email ?? '').trim();
  const website = (fields.website ?? '').trim();
  const address = (fields.address ?? '').trim();

  if (org) lines.push(`ORG:${escv(org)}`);
  if (title) lines.push(`TITLE:${escv(title)}`);
  if (phone) lines.push(`TEL;TYPE=CELL:${escv(phone)}`);
  if (email) lines.push(`EMAIL:${escv(email)}`);
  if (website) lines.push(`URL:${escv(website)}`);
  if (address) lines.push(`ADR;TYPE=WORK:;;${escv(address)};;;;`);
  lines.push('END:VCARD');

  return lines.join('\r\n');
}
