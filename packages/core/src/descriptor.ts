/**
 * Machine-readable tool descriptors.
 *
 * Optional, static metadata per tool so a catalog (Levix v6's capability
 * registry, a docs generator, a CLI index) can be produced from source of
 * truth instead of copied lists. Pure types + data: importing this costs
 * nothing at runtime unless the values are used.
 */
export interface ToolDescriptor<TLimits = Record<string, number>> {
  /** Dotted identifier, e.g. `'pdf.merge'`. Stable across versions. */
  id: string;
  /** npm package that exports the implementation. */
  package: string;
  /** Package version the descriptor was written against. */
  version: string;
  runtimes: Array<'browser' | 'node' | 'worker' | 'edge'>;
  /** True when the tool runs identically everywhere with no adapters. */
  pure: boolean;
  /** JSON Schema (Draft 2020-12) describing the tool's options. */
  inputSchema?: Record<string, unknown>;
  /** Limits applied when the caller passes none. */
  defaultLimits?: Partial<TLimits>;
}
