import { parseCsv } from './csv.js';
import { ImportError } from './errors.js';
import type { ContactStore } from './contacts.js';
import { SeenEmails } from './dedupe.js';
import { mapHeader, recordFrom, type Column } from './schema.js';
import type { SuppressionList } from './suppression.js';
import { cleanRecord } from './validate.js';

export interface RowError {
  readonly line: number;
  /** The column the problem is in, or `null` when it is the row as a whole. */
  readonly column: Column | null;
  readonly message: string;
}

export interface ImportReport {
  /** Data rows read, not counting the header or blank lines. */
  readonly rows: number;
  readonly created: number;
  readonly updated: number;
  readonly unchanged: number;
  /** Rows not imported: each has at least one entry in `errors`. */
  readonly skipped: number;
  readonly errors: readonly RowError[];
  /** Header names that were not imported. */
  readonly ignoredColumns: readonly string[];
}

export interface ImportOptions {
  /** Validate and count, but change nothing in the store. */
  readonly dryRun?: boolean;
  /** Addresses never to import: a row with one is skipped, naming the reason. */
  readonly suppressed?: SuppressionList;
}

export function importCsv(text: string, store: ContactStore, options: ImportOptions = {}): ImportReport {
  const [header, ...rows] = parseCsv(text);
  if (header === undefined) {
    throw new ImportError('empty_file', 'the file has no header row');
  }
  const map = mapHeader(header.fields);
  const seen = new SeenEmails();
  const errors: RowError[] = [];
  const counts = { created: 0, updated: 0, unchanged: 0, skipped: 0 };

  for (const row of rows) {
    if (row.problem !== undefined) {
      errors.push({ line: row.line, column: null, message: row.problem });
      counts.skipped += 1;
      continue;
    }
    if (row.fields.length !== map.columns.length) {
      errors.push({
        line: row.line,
        column: null,
        message: `expected ${String(map.columns.length)} fields but found ${String(row.fields.length)}`,
      });
      counts.skipped += 1;
      continue;
    }
    const { record, issues } = cleanRecord(recordFrom(map, row.fields));
    if (record === null) {
      errors.push(...issues.map((issue) => ({ line: row.line, ...issue })));
      counts.skipped += 1;
      continue;
    }
    const first = seen.check(record.email, row.line);
    if (first !== null) {
      errors.push({ line: row.line, column: 'email', message: `duplicate of line ${String(first)}` });
      counts.skipped += 1;
      continue;
    }
    const suppressed = options.suppressed?.reasonFor(record.email) ?? null;
    if (suppressed !== null) {
      errors.push({ line: row.line, column: 'email', message: `suppressed: ${suppressed}` });
      counts.skipped += 1;
      continue;
    }
    if (options.dryRun === true) {
      counts[store.get(record.email) === undefined ? 'created' : 'updated'] += 1;
    } else {
      counts[store.upsert(record)] += 1;
    }
  }
  return { rows: rows.length, ...counts, errors, ignoredColumns: map.ignored };
}
