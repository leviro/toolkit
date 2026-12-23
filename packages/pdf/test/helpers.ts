/**
 * Test helpers: fixture loading and runtime document construction.
 *
 * Runtime documents get a unique geometry per page (width = 300 + i*20) so
 * page ORDER is assertable from the output alone — the same trick
 * Toolbay's e2e merge test uses.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { degrees, PDFDocument, StandardFonts } from 'pdf-lib';

export const FIXTURES = join(import.meta.dirname, 'fixtures');

export function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(FIXTURES, name)));
}

/**
 * A document whose page i has width 300 + i*20 (height 200), each page
 * stamped with its index. Widths are unique, so any permutation of pages is
 * verifiable from the output's page geometry.
 */
export async function makeOrderDoc(pageCount: number, startRotation = 0): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([300 + i * 20, 200]);
    if (startRotation !== 0) page.setRotation(degrees(startRotation));
    page.drawText(`page ${i}`, { x: 10, y: 100, size: 12, font });
  }
  return doc.save();
}

/** Widths of every page of a saved document, in order. */
export async function pageWidths(bytes: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.load(bytes);
  const out: number[] = [];
  for (let i = 0; i < doc.getPageCount(); i++) out.push(doc.getPage(i).getWidth());
  return out;
}

export async function pageRotations(bytes: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.load(bytes);
  const out: number[] = [];
  for (let i = 0; i < doc.getPageCount(); i++) out.push(doc.getPage(i).getRotation().angle);
  return out;
}
