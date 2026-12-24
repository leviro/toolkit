# @leviro/toolkit-data

Pure data toolkit: JSON formatting/validation, JSON↔YAML↔CSV↔XML conversion, CSV parsing/serialization with a spreadsheet formula-injection guard, bounded XML entity expansion, and TypeScript interface generation. Zero UI, zero framework.

```sh
npm install @leviro/toolkit-data
```

- **Runtimes:** Node.js ≥ 20 (ESM + CJS, including node10 classic resolution via physical subpath shims), evergreen browsers, edge workers.
- **Dependencies:** [`@leviro/toolkit-core`](../core), `js-yaml@^5.6.1`, `fast-xml-parser@^5.12.1` (both inlined into the bundles; see [`docs/DEPENDENCY-AUDIT.md`](../../docs/DEPENDENCY-AUDIT.md) at the repo root for the full evaluation and license verification).
- **Size (CI-enforced, gzip, deps inlined):** root 46 kB · `/yaml` 18.5 kB · `/xml` 26.5 kB · `/csv` 1.3 kB · `/json` 1.9 kB.
- **License:** MIT.

## Subpaths

Heavy parsers stay out of bundles that don't need them:

```ts
import { formatJson } from '@leviro/toolkit-data/json'; // 1.9 kB — no parsers
import { parseCsv } from '@leviro/toolkit-data/csv'; // 1.3 kB — hand-rolled, zero deps
import { parseYaml } from '@leviro/toolkit-data/yaml'; // pulls the js-yaml closure
import { parseXml } from '@leviro/toolkit-data/xml'; // pulls the fast-xml-parser closure
import { convertData } from '@leviro/toolkit-data'; // everything
```

## API

### `formatJson(input, options?)`

Pretty-print (default indent 2) or minify. `options.minify`, `options.indent` (0–10), `options.limits`.

```ts
formatJson('{"a":1,"b":[1,2]}'); // '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}'
formatJson('{"a":1}', { minify: true }); // '{"a":1}'
```

Throws `ToolkitError('MALFORMED_INPUT')` on invalid JSON, `LIMIT_EXCEEDED` past the input/output/depth budgets, `INVALID_INPUT` on a non-string input or bad indent.

### `validateJson(input, options?)`

Non-throwing verdict for form UIs: `{ valid: true, value }` or `{ valid: false, error, line?, column? }`. Structural problems (including exceeding `maxDepth`) come back as `valid: false`; resource budgets still throw.

### `jsonToTypeScript(input, options?)`

Generate TypeScript interfaces and type aliases from a JSON sample: identical shapes sharing a PascalCase base name are deduplicated regardless of key order, colliding type names (including nested recursive-looking keys and `rootName` collisions) are disambiguated deterministically, type identifiers are sanitized (numeric-leading, punctuation/Unicode/empty, reserved words), array item names are naively singularised (`users` → `User`), non-identifier keys are escaped as string literals, `null` members become optional, empty arrays become `unknown[]`, scalars map to `number`/`boolean`/`string`, and scalar/array roots yield `export type <Root> = ...` (preserving heterogeneous element shapes as unions).

```ts
jsonToTypeScript('{"users":[{"id":1,"name":"x"}]}');
// export interface User {
//   id: number;
//   name: string;
// }
//
// export interface Root {
//   users: User[];
// }
```

`options.rootName` (default `'Root'`) names the root type. The output budget (`maxOutputChars`) is charged as interfaces are generated — an amplifying sample stops with `LIMIT_EXCEEDED` instead of allocating a giant file.

### `parseCsv(input, options?)` / `serializeCsv(data, options?)`

A hand-rolled CSV state machine — including its quirks, which are the contract:

- A `"` **anywhere** outside quotes toggles quoted mode (RFC 4180 says only at field start). `a"b"c,d` parses with header `abc`.
- Rows with a single empty cell are dropped; the first surviving row is the header.
- Missing trailing cells become `''`; duplicate headers resolve last-wins (`Object.fromEntries`).
- `\r\n` and bare `\r` line endings normalise to `\n` before parsing.
- The serializer writes the header as the union of every record's keys in first-seen order, maps `null`/`undefined` to empty cells, and `JSON.stringify`s nested objects/arrays into cells.

Toolkit fixes (pinned by tests):

- **BOM stripped** on input.
- **Bare `\r` inside a field is quoted** by the serializer (an unquoted CR breaks line structure in strict readers).
- **Formula neutralisation is ON by default — headers included:** cells AND header keys starting with `=`, `+`, `-`, `@`, tab, or CR are prefixed with `'` so Excel/Sheets/Numbers render them as text instead of executing them (OWASP CSV injection; a `=CMD()` key is a formula like any other cell). This hits negative numbers (`-5` → `'-5`); pass `{ neutralizeFormulas: false }` for byte-parity (reference-pinned).
- **Headers are escaped like values:** a key containing the delimiter, a quote, or a newline is quoted (`"a,b"`, `"a""b"`, `"a\nb"`); joining raw keys corrupts the header row.
- **The quote set follows the delimiter:** with `delimiter: ';'`, a value containing `;` is quoted and a value containing `,` is not.
- **Budgets are enforced incrementally while parsing** — `maxColumns` on every row (not just the header), `maxRecords` as rows complete, and total cells against `maxNodes` — before the expanded record objects are allocated. Serialization charges the output budget per cell during construction, so a `JSON.stringify`-amplified object cell cannot allocate past it.

- **Own-property lookup during serialization:** missing keys (such as `constructor`, `toString`, or `__proto__`) emit empty cells instead of resolving inherited `Object.prototype` members; parsed records store special headers as own data properties without mutating prototypes.
- **Strict delimiter validation:** `delimiter` must be a single UTF-16 code unit other than `\n`, `\r`, `"`, or `\0` (non-string/`null` values and invalid options throw `INVALID_INPUT` consistently in both `parseCsv` and `serializeCsv`).

```ts
parseCsv('id,name\n1,"Ali, A"\n'); // [{ id: '1', name: 'Ali, A' }]
serializeCsv([{ a: '=SUM(1)' }]); // "a\n'=SUM(1)"
serializeCsv([{ a: -5 }], { neutralizeFormulas: false }); // 'a\n-5'
```

Options: `delimiter` (single char excluding `\n`, `\r`, `"`, `\0`, default `,`), `lineEnding` (`'\n'` default or `'\r\n'`), `limits`.

### `parseYaml(input, options?)` / `dumpYaml(value, options?)`

js-yaml 5.6.1 with js-yaml-4.x resolution semantics restored — the schema js-yaml 4.x used as its default:

- timestamps → `Date` objects,
- `<<` merge keys applied,
- `!!binary` → `Uint8Array`, omap/pairs tags,
- YAML 1.1 booleans, 4.x style: only `true`/`false` resolve; `yes`/`no`/`on`/`off` stay strings.

Duplicate mapping keys are an error (js-yaml 4+/5 default). Empty documents are an error. `!!js` tags are rejected (safe schema).

**Alias-bomb defense:** a 2 KB document of anchors and repeated aliases (`a: &x [...]`, `b: [*x,*x]`, ×24 levels) expands to millions of nodes when stringified. `parseYaml`/`dumpYaml` count expansions — not distinct objects — against `maxNodes` (default 5,000,000) and reject with `LIMIT_EXCEEDED`.

### `parseXml(input, options?)` / `serializeXml(value, options?)`

fast-xml-parser 5.12.1: attributes become `@_`-prefixed keys, repeated elements become arrays, numeric tag values are inferred as numbers (`42` → `42`, `007` → `7`, `1e3` → `1000`), the builder pretty-prints by default (`format: true`, `indentBy` two spaces; `options.format`/`options.indent`/`options.rootName` override). The parser is lenient about mismatched tags and rejects `__proto__`/`constructor` element names natively.

**Bounded entity expansion** — the billion-laughs defense fast-xml-parser does not provide. The DTD's `<!ENTITY>` definitions are extracted (cap: `maxEntityDefinitions`, default 1,000), the DOCTYPE is stripped by a linear scanner, and the parser runs with entity expansion off; a toolkit expander then resolves built-ins (`&amp;` `&lt;` `&gt;` `&quot;` `&apos;`), numeric references (`&#65;`, `&#x42;`), and custom entities under four budgets:

- a total expansion budget (`maxEntityExpansionChars`, default 64,000,000), checked before each expansion allocates,
- a node budget (`maxNodes`, default 5,000,000) charged per visited node before that cell's expansion,
- cycle detection — a self-referencing entity is `MALFORMED_INPUT`, not a hang,
- the input budget.

Reference scanning is bounded (256 chars per `&`), so `&`-heavy prose cannot degrade the walk quadratically. Entity lookup is own-property-safe: `&constructor;`, `&toString;`, `&__proto__;` stay literal text instead of resolving to inherited `Object.prototype` members. Undefined entity references stay literal, matching the native parser. A 2⁹-level laugh bomb (≈1.2 KB input → 524,288 chars) parses in ~200 ms; the same shape at 2²⁴ dies against the budget instead of the heap.

### `convertData(input, from, to, options?)`

`from`/`to` ∈ `json` | `yaml` | `csv` | `xml` — all 12 pairs. Parses with the source format's parser (including its limits and parity semantics), then serializes with the target's.

```ts
convertData('{"a":1}', 'json', 'yaml'); // 'a: 1\n'
convertData('id,n\n1,أحمد\n', 'csv', 'json'); // '[\n  {\n    "id": "1",\n    "n": "أحمد"\n  }\n]'
convertData('<r v="42"/>', 'xml', 'json'); // '{\n  "r": {\n    "@_v": "42"\n  }\n}'
```

Options: `indent` (JSON output, default 2), `delimiter`/`lineEnding`/`neutralizeFormulas` (CSV), `xmlFormat`/`xmlRootName` (XML), `limits`.

** note:** there is no root wrapping — a JSON array converted to XML produces bare `<0>`, `<1>`… roots; pass `xmlRootName: 'items'` to wrap.

### Limits

Every function accepts `options.limits` (partial). Defaults:

| Limit                     | Default    | Guards against                                                           |
| ------------------------- | ---------- | ------------------------------------------------------------------------ |
| `maxInputChars`           | 10,000,000 | 10 MB input budget                                                       |
| `maxOutputChars`          | 50,000,000 | output blowups (CSV/TS generation charge during construction, not after) |
| `maxDepth`                | 256        | deep nesting (JSON/YAML/XML values, builder)                             |
| `maxRecords`              | 100,000    | CSV rows (enforced as rows complete)                                     |
| `maxColumns`              | 10,000     | CSV row width — every parsed row and the serializer's key union          |
| `maxNodes`                | 5,000,000  | YAML alias/DAG expansion, CSV total cells, XML expansion walk            |
| `maxEntityDefinitions`    | 1,000      | XML DTD entity count                                                     |
| `maxEntityExpansionChars` | 64,000,000 | XML billion laughs                                                       |

Non-positive/non-integer limits throw `INVALID_INPUT` rather than silently disabling the check. Note the parser-native caps that sit under these: fast-xml-parser rejects nesting past 101 levels, js-yaml 5 past 100 — both surface as `MALFORMED_INPUT`.

## Lossy conversions & type inference (documented, pinned by tests)

- **CSV cells are strings.** `1` in, `"1"` out. Numbers are not inferred on the CSV path.
- **Nested values in CSV** serialize as `JSON.stringify` cells; they do not flatten.
- **YAML timestamps** become `Date` objects. JSON-serializing them yields ISO strings; dumping them back to YAML yields a _quoted_ string (no longer a timestamp) — the round trip is lossy by design.
- **YAML `yes`/`no`** are strings, so `csv → yaml` quotes them (`'yes'`) to survive re-parsing.
- **XML numeric inference** (`007` → `7`) is aggressive and one-way: `42` in, `"42"` out of CSV.
- **XML attributes** are data under `@_` keys; repeated elements are arrays — `xml → csv` of a nested document yields one row whose cell is the JSON of the sub-object.
- **Duplicate CSV headers** collapse (last wins); **duplicate YAML keys** are rejected.
- **BOMs are stripped** everywhere.

## Errors

All failures are `ToolkitError` (from `@leviro/toolkit-core`) with stable codes: `INVALID_INPUT` (bad options/limits/types), `MALFORMED_INPUT` (unparseable documents, cyclic entities, parser rejections), `LIMIT_EXCEEDED` (any budget), `PROCESSING_FAILED` (builder failures).
